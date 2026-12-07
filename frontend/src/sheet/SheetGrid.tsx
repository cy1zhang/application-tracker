import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type TdHTMLAttributes } from "react";

import { updateApplication } from "../api/client";
import type { AiChange, Application, ApplicationPatch } from "../api/types";
import { UNKNOWN } from "../applications/labels";
import { isActive, statusKey } from "../applications/statuses";
import { formatDateTime, formatRelative } from "../format/dates";
import { EditableCell, type EditableField } from "./EditableCell";
import { RowMenu } from "./RowMenu";
import type { SortKey } from "./sorting";
import { GRID_COLUMNS, columnLetter, type ColumnKey, type GridColumn } from "./columns";

/** The spreadsheet's active cell: a row and a visible column, or the row's actions. */
export type ActiveCell = { applicationId: string; column: ColumnKey | "actions" };

type Props = {
  applications: Application[];
  /** Visible columns in display order; defaults to all of them. */
  columns?: readonly GridColumn[];
  allApplications?: Application[];
  /** Show active-pipeline rows (OA, interviewing, offer) first, under a group label, keeping the given order. */
  pinActive?: boolean;
  /** Previous visit (ISO): rows updated after it get a "new" dot in the row-number gutter. */
  newSince?: string | null;
  sortKey: SortKey;
  direction: "asc" | "desc";
  onSort: (key: SortKey) => void;
  onSelect: (applicationId: string) => void;
  onReload: () => Promise<void> | void;
  /** Fields per application that the AI changed recently (see recentAiFields); their cells are tinted. */
  recentChanges?: Map<string, Set<string>>;
  /** Element describing the tint (the legend), referenced by tinted cells' edit buttons. */
  recentHintId?: string;
  /** AI changes, so a row's history can offer Undo. */
  aiChanges?: AiChange[];
  onAiChanged?: () => Promise<void> | void;
  onSaveError?: (application: Application, field: EditableField, message: string) => void;
  onEditStart?: (application: Application, field: EditableField) => void;
  /** Controlled active cell; when omitted the grid keeps its own. */
  activeCell?: ActiveCell | null;
  onActiveCellChange?: (cell: ActiveCell) => void;
};

type RowGroup = { key: string; label?: string; description?: string; rows: Application[] };

function rowGroups(applications: Application[], pinActive: boolean): RowGroup[] {
  if (!pinActive) return [{ key: "all", rows: applications }];
  const active = applications.filter(isActive);
  const rest = applications.filter((application) => !isActive(application));
  // A lone group needs no label; its rows are already in order.
  if (active.length === 0 || rest.length === 0) return [{ key: "all", rows: applications }];
  return [
    { key: "active", label: "Active pipeline", description: "OA, interviewing and offer · pinned above the rest", rows: active },
    { key: "rest", label: "Everything else", rows: rest },
  ];
}

/** Rows in the order the grid renders them (pinned group first); arrow keys and row numbers follow this order. */
export function renderedRows(applications: Application[], pinActive: boolean): Application[] {
  return rowGroups(applications, pinActive).flatMap((group) => group.rows);
}

/** The control that takes focus when a cell becomes active: a header's sort button, its edit button, the row-menu
 * trigger, or the cell itself. */
function cellTarget(cell: HTMLElement): HTMLElement {
  if (cell.tagName === "TH") return cell.querySelector<HTMLElement>("button") ?? cell;
  return cell.querySelector<HTMLElement>("[data-sheet-cell] > button, .sheet-row-menu > button") ?? cell;
}

/** Arrow keys act only on a cell's own controls, never inside an editor, menu, drawer or popover. */
function isCellTarget(target: HTMLElement, cell: HTMLElement): boolean {
  return target === cell || target === cellTarget(cell) || target.classList.contains("sheet-detail-button");
}

const PAGE_ROWS = 10;

/** Row -1 is the header row (sortable columns only, no actions); body rows are 0…lastRow. */
function nextCell(event: KeyboardEvent, row: number, col: number, lastRow: number, lastCol: number, lastHeaderCol: number): [number, number] | null {
  if (event.altKey || event.metaKey || event.shiftKey) return null;
  if (event.ctrlKey) {
    if (event.key === "Home") return [0, 0];
    if (event.key === "End") return [lastRow, lastCol];
    return null;
  }
  const header = row === -1;
  const rowLastCol = header ? lastHeaderCol : lastCol;
  const clamp = (value: number, last: number) => Math.min(Math.max(value, 0), last);
  // The header is reached only by ArrowUp from the first row; paging stays within the body.
  const clampRow = (value: number) => Math.min(Math.max(value, header ? -1 : 0), lastRow);
  switch (event.key) {
    case "ArrowUp": return row === 0 && col <= lastHeaderCol ? [-1, col] : [clampRow(row - 1), col];
    case "ArrowDown": return [clampRow(row + 1), col];
    case "ArrowLeft": return [row, clamp(col - 1, rowLastCol)];
    case "ArrowRight": return [row, clamp(col + 1, rowLastCol)];
    case "Home": return [row, 0];
    case "End": return [row, rowLastCol];
    case "PageUp": return [clampRow(row - PAGE_ROWS), col];
    case "PageDown": return [clampRow(row + PAGE_ROWS), col];
    default: return null;
  }
}

/** The row-menu trigger lives in RowMenu; keep it out of the Tab order unless its cell is the grid's Tab stop. */
type CellProps = TdHTMLAttributes<HTMLTableCellElement> & { "data-cell": string; "data-active"?: string };

function ActionsCell({ tabbable, children, ...cellProps }: CellProps & { tabbable: boolean; children: ReactNode }) {
  const cell = useRef<HTMLTableCellElement>(null);
  useLayoutEffect(() => {
    const trigger = cell.current?.querySelector<HTMLElement>(".sheet-row-menu > button");
    if (trigger) trigger.tabIndex = tabbable ? 0 : -1;
  });
  return <td ref={cell} {...cellProps}>{children}</td>;
}

/** Marks for cells whose value is missing: cycle and status need input; other unknown values read as missing. */
function missingValueAttributes(application: Application, column: GridColumn) {
  if (column.key === "cycle") return application.season === null && application.year === null ? { "data-needs-input": "" } : {};
  if (column.key === "status") return application.status === null ? { "data-needs-input": "" } : {};
  if (column.key === "role_type") return application.role_type === null || application.role_type === "unknown" ? { "data-unknown": "" } : {};
  if (column.key === "updated_at") return {};
  return application[column.key] === null ? { "data-unknown": "" } : {};
}

/** Whether the AI changed the column's value recently (Cycle: its season or year). */
function isRecent(application: Application, column: GridColumn, recentChanges?: Map<string, Set<string>>): boolean {
  const fields = recentChanges?.get(application.application_id);
  if (!fields || column.field === null) return false;
  return column.field === "cycle" ? fields.has("season") || fields.has("year") : fields.has(column.field);
}

export function SheetGrid({ applications, columns = GRID_COLUMNS, allApplications = applications, pinActive = false, newSince = null, sortKey, direction, onSort, onSelect, onReload, recentChanges, recentHintId, aiChanges, onAiChanged, onSaveError, onEditStart, activeCell, onActiveCellChange }: Props) {
  const saves = useRef(new Map<string, Promise<Application>>());
  const table = useRef<HTMLTableElement>(null);
  const [ownActiveCell, setOwnActiveCell] = useState<ActiveCell | null>(null);
  // A focused sort button holds the grid's Tab stop until a body cell is focused again (not shared with the strip).
  const [headerStop, setHeaderStop] = useState<ColumnKey | null>(null);
  const active = activeCell === undefined ? ownActiveCell : activeCell;
  // After a row's history drawer closes and the grid reloads, the row's actions control (or, if the row is gone,
  // the grid's Tab stop) takes focus back: the reload may have remounted the row in another group or removed it.
  const [refocusRow, setRefocusRow] = useState<string | null>(null);

  async function reloadAfterDrawer(applicationId: string) {
    await onAiChanged?.();
    setRefocusRow(applicationId);
  }

  useLayoutEffect(() => {
    if (refocusRow === null) return;
    setRefocusRow(null);
    const grid = table.current;
    if (!grid || grid.contains(document.activeElement)) return;
    const row = Array.from(grid.querySelectorAll<HTMLElement>("tr[data-application-id]")).find((item) => item.dataset.applicationId === refocusRow);
    const target = row?.querySelector<HTMLElement>(".sheet-row-menu > button") ?? grid.querySelector<HTMLElement>('[tabindex="0"]');
    target?.focus();
  }, [refocusRow]);

  function saveApplication(snapshot: Application, patch: ApplicationPatch) {
    const previous = saves.current.get(snapshot.application_id);
    const send = (latest?: Application) => updateApplication(snapshot.application_id, {
      ...patch,
      expected_version: Math.max(snapshot.version, latest?.version ?? snapshot.version),
    });
    const pending = previous ? previous.then(send, () => send()) : send();
    saves.current.set(snapshot.application_id, pending);
    return pending;
  }

  function cellContent(application: Application, column: GridColumn, tabIndex: number, recent: boolean) {
    if (column.field === null) {
      return <time className="sheet-updated" dateTime={application.updated_at} title={formatDateTime(application.updated_at)}>{formatRelative(application.updated_at)}</time>;
    }
    const cell = <span className="sheet-value">
      <EditableCell application={application} field={column.field} onSave={saveApplication} onSaved={onReload} onConflict={onReload} onSaveError={onSaveError} onEditStart={onEditStart} tabIndex={tabIndex} describedBy={recent ? recentHintId : undefined} />
    </span>;
    if (column.key !== "company") return cell;
    return <span className="sheet-company">
      {cell}
      <button type="button" tabIndex={tabIndex} className="sheet-detail-button" aria-label={`Open details for ${application.company ?? UNKNOWN}`} title="Open details" onClick={() => onSelect(application.application_id)} />
    </span>;
  }

  const groups = rowGroups(applications, pinActive);
  const rows = groups.flatMap((group) => group.rows);
  const navColumns: ActiveCell["column"][] = [...columns.map((column) => column.key), "actions"];
  const activeRow = active ? rows.findIndex((application) => application.application_id === active.applicationId) : -1;
  const activeCol = activeRow >= 0 && active ? navColumns.indexOf(active.column) : -1;
  // The one Tab stop: a focused sort button, else the active cell, else the first cell of its row (column hidden),
  // else the first cell.
  const headerStopCol = headerStop === null ? -1 : columns.findIndex((column) => column.key === headerStop);
  const stopRow = headerStopCol >= 0 ? -1 : Math.max(activeRow, 0);
  const stopCol = headerStopCol >= 0 ? headerStopCol : Math.max(activeCol, 0);

  function activate(cell: ActiveCell) {
    setHeaderStop(null);
    if (active?.applicationId === cell.applicationId && active.column === cell.column) return;
    setOwnActiveCell(cell);
    onActiveCellChange?.(cell);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTableElement>) {
    if (event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    const cell = target.closest<HTMLElement>("[data-cell]");
    if (!cell || !isCellTarget(target, cell)) return;
    const [row, col] = cell.dataset.cell!.split(":").map(Number);
    const next = nextCell(event, row, col, rows.length - 1, navColumns.length - 1, columns.length - 1);
    if (next === null) return;
    event.preventDefault();
    const nextCellElement = table.current?.querySelector<HTMLElement>(`[data-cell="${next[0]}:${next[1]}"]`);
    if (nextCellElement) cellTarget(nextCellElement).focus();
  }

  let rowNumber = 0;

  return (
    <div className="sheet-grid-scroll" role="region" aria-label="Applications grid">
      <table ref={table} className="sheet-grid" onKeyDown={handleKeyDown}>
        <thead>
          <tr className="sheet-letter-row" aria-hidden="true">
            <th className="sheet-gutter" />
            {columns.map(({ key }) => <th key={key} className={`sheet-col-${key}`} data-active-col={navColumns[activeCol] === key ? "" : undefined}>{columnLetter(key)}</th>)}
            <th className="sheet-col-actions" />
          </tr>
          <tr>
            <th scope="col" aria-label="Row" className="sheet-gutter" />
            {columns.map(({ key, label }, col) => (
              <th key={key} scope="col" className={`sheet-col-${key}`} data-cell={`-1:${col}`} aria-sort={sortKey === key ? (direction === "asc" ? "ascending" : "descending") : undefined}>
                <button type="button" tabIndex={stopRow === -1 && stopCol === col ? 0 : -1} onFocus={() => setHeaderStop(key)} onClick={() => onSort(key)}>{label}</button>
              </th>
            ))}
            <th scope="col" aria-label="Actions" className="sheet-col-actions" />
          </tr>
        </thead>
        {groups.map((group) => (
          <tbody key={group.key}>
            {group.label && <tr className="sheet-group-row">
              <th scope="rowgroup" colSpan={columns.length + 2}>
                <span className="sheet-group-label">
                  <strong>{group.label}</strong><span className="sheet-group-count">{group.rows.length}</span>
                  {group.description && <span className="sheet-group-description">{group.description}</span>}
                </span>
              </th>
            </tr>}
            {group.rows.map((application) => {
              const row = rowNumber;
              rowNumber += 1;
              const isNew = newSince !== null && Date.parse(application.updated_at) > Date.parse(newSince);
              const cellProps = (col: number): CellProps => ({
                "data-cell": `${row}:${col}`,
                "data-active": row === activeRow && col === activeCol ? "" : undefined,
                onFocus: () => activate({ applicationId: application.application_id, column: navColumns[col] }),
              });
              const tabbable = (col: number) => row === stopRow && col === stopCol;
              return <tr key={application.application_id} data-application-id={application.application_id}>
                <th scope="row" className="sheet-gutter" data-active-row={row === activeRow ? "" : undefined}>{rowNumber}{isNew && <span role="img" aria-label="New since last visit" className="sheet-new-dot" />}</th>
                {columns.map((column, col) => {
                  const recent = isRecent(application, column, recentChanges);
                  return <td key={column.key} className={`sheet-col-${column.key}`} {...cellProps(col)} tabIndex={column.field === null ? (tabbable(col) ? 0 : -1) : undefined} data-status={column.key === "status" ? statusKey(application.status) : undefined} data-recent-change={recent ? "ai" : undefined} {...missingValueAttributes(application, column)}>{cellContent(application, column, tabbable(col) ? 0 : -1, recent)}</td>;
                })}
                <ActionsCell className="sheet-col-actions" tabbable={tabbable(columns.length)} {...cellProps(columns.length)}><RowMenu application={application} candidates={allApplications.filter((item) => item.application_id !== application.application_id)} onChanged={onReload} aiChanges={aiChanges} onAiChanged={() => reloadAfterDrawer(application.application_id)} /></ActionsCell>
              </tr>;
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}
