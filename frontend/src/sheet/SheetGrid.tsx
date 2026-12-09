import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type TdHTMLAttributes } from "react";

import type { Application } from "../api/types";
import { isActive, roundAllowed, statusKey } from "../applications/statuses";
import { formatDateTime, formatRelative } from "../format/dates";
import { EditableCell, type EditableField } from "./EditableCell";
import { INSPECT_SHORTCUT, RowMenu } from "./RowMenu";
import { useRowSaves, type SaveApplication } from "./rowSaves";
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
  /** Opens the row inspector (Shift+Enter on a row's cell, or the row actions menu). */
  onSelect: (applicationId: string) => void;
  onReload: () => Promise<void> | void;
  /** Row-save queue shared with the inspector (see Sheet); the grid keeps its own when omitted. */
  saveApplication?: SaveApplication;
  /** Fields per application that rules or the AI changed recently (see recentFields); their cells are tinted. */
  recentChanges?: Map<string, Set<string>>;
  /** Element describing the tint (the legend), referenced by tinted cells' edit buttons. */
  recentHintId?: string;
  onSaveError?: (application: Application, field: EditableField, message: string) => void;
  onEditStart?: (application: Application, field: EditableField) => void;
  /** Controlled active cell; when omitted the grid keeps its own. */
  activeCell?: ActiveCell | null;
  onActiveCellChange?: (cell: ActiveCell) => void;
  /** Called when the grid unmounts (say, an edit leaves no rows under the filters), which fires no blur. */
  onUnmount?: () => void;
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
  return target === cell || target === cellTarget(cell);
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
  // A round before interviewing is not applicable rather than unknown.
  if (column.key === "interview_round") return application.interview_round === null && roundAllowed(application.status) ? { "data-unknown": "" } : {};
  return application[column.key] === null ? { "data-unknown": "" } : {};
}

/** Whether rules or the AI changed the column's value recently (Cycle: its season or year). */
function isRecent(application: Application, column: GridColumn, recentChanges?: Map<string, Set<string>>): boolean {
  const fields = recentChanges?.get(application.application_id);
  if (!fields || column.field === null) return false;
  return column.field === "cycle" ? fields.has("season") || fields.has("year") : fields.has(column.field);
}

export function SheetGrid({ applications, columns = GRID_COLUMNS, allApplications = applications, pinActive = false, newSince = null, sortKey, direction, onSort, onSelect, onReload, saveApplication: sharedSaves, recentChanges, recentHintId, onSaveError, onEditStart, activeCell, onActiveCellChange, onUnmount }: Props) {
  const ownSaves = useRowSaves();
  const saveApplication = sharedSaves ?? ownSaves;
  const table = useRef<HTMLTableElement>(null);
  const unmounted = useRef(onUnmount);
  unmounted.current = onUnmount;
  useEffect(() => () => unmounted.current?.(), []);
  const [ownActiveCell, setOwnActiveCell] = useState<ActiveCell | null>(null);
  // A focused sort button holds the grid's Tab stop until a body cell is focused again (not shared with the strip).
  const [headerStop, setHeaderStop] = useState<ColumnKey | null>(null);
  const active = activeCell === undefined ? ownActiveCell : activeCell;

  function cellContent(application: Application, column: GridColumn, tabIndex: number, recent: boolean) {
    if (column.field === null) {
      return <time className="sheet-updated" dateTime={application.updated_at} title={formatDateTime(application.updated_at)}>{formatRelative(application.updated_at)}</time>;
    }
    return <span className="sheet-value">
      <EditableCell application={application} field={column.field} onSave={saveApplication} onSaved={onReload} onConflict={onReload} onSaveError={onSaveError} onEditStart={onEditStart} tabIndex={tabIndex} describedBy={recent ? recentHintId : undefined} keyShortcuts={tabIndex === 0 ? INSPECT_SHORTCUT : undefined} />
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
    if (event.key === "Enter" && event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (row < 0) return;
      event.preventDefault();
      onSelect(rows[row].application_id);
      return;
    }
    const next = nextCell(event, row, col, rows.length - 1, navColumns.length - 1, columns.length - 1);
    if (next === null) return;
    event.preventDefault();
    const nextCellElement = table.current?.querySelector<HTMLElement>(`[data-cell="${next[0]}:${next[1]}"]`);
    if (nextCellElement) cellTarget(nextCellElement).focus();
  }

  let rowNumber = 0;

  return (
    <div className="sheet-grid-scroll" role="region" aria-label="Applications grid" tabIndex={-1}>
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
        {/* One stable <tbody> with flat, keyed rows: a reload that changes the grouping (say, the last active row is
            rejected) moves rows instead of remounting them, so an open editor keeps its unsaved draft. */}
        <tbody>
          {groups.flatMap((group) => [
            ...(group.label ? [<tr key={`group-${group.key}`} className="sheet-group-row">
              <th colSpan={columns.length + 2}>
                <span className="sheet-group-label">
                  <strong>{group.label}</strong><span className="sheet-group-count">{group.rows.length}</span>
                  {group.description && <span className="sheet-group-description">{group.description}</span>}
                </span>
              </th>
            </tr>] : []),
            ...group.rows.map((application) => {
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
                  return <td key={column.key} className={`sheet-col-${column.key}`} {...cellProps(col)} tabIndex={column.field === null ? (tabbable(col) ? 0 : -1) : undefined} aria-keyshortcuts={column.field === null && tabbable(col) ? INSPECT_SHORTCUT : undefined} data-status={column.key === "status" ? statusKey(application.status) : undefined} data-recent-change={recent ? "" : undefined} {...missingValueAttributes(application, column)}>{cellContent(application, column, tabbable(col) ? 0 : -1, recent)}</td>;
                })}
                <ActionsCell className="sheet-col-actions" tabbable={tabbable(columns.length)} {...cellProps(columns.length)}><RowMenu application={application} candidates={allApplications.filter((item) => item.application_id !== application.application_id)} onChanged={onReload} onInspect={() => onSelect(application.application_id)} /></ActionsCell>
              </tr>;
            }),
          ])}
        </tbody>
      </table>
    </div>
  );
}
