import { useState } from "react";

import type { EditableField } from "./EditableCell";
import type { SortKey } from "./sorting";

export type ColumnKey = SortKey;

export type GridColumn = {
  key: ColumnKey;
  label: string;
  /** The inline editor for this column; null for read-only columns. */
  field: EditableField | null;
  /** Company is frozen (sticky) and identifies the row, so it can't be hidden. */
  hideable: boolean;
};

/** Grid columns in display order (mockup A-Sheet-Grid). Widths live in styles.css as `.sheet-col-<key>`. */
export const GRID_COLUMNS: readonly GridColumn[] = [
  { key: "company", label: "Company", field: "company", hideable: false },
  { key: "role", label: "Role", field: "role", hideable: true },
  { key: "cycle", label: "Cycle", field: "cycle", hideable: true },
  { key: "status", label: "Status", field: "status", hideable: true },
  { key: "interview_round", label: "Round", field: "interview_round", hideable: true },
  { key: "role_type", label: "Role type", field: "role_type", hideable: true },
  { key: "application_date", label: "Applied", field: "application_date", hideable: true },
  { key: "updated_at", label: "Last update", field: null, hideable: true },
];

/** Spreadsheet column letter (A, B, …). Fixed per column, so hiding a column leaves a gap like a spreadsheet does. */
export function columnLetter(key: ColumnKey): string {
  return String.fromCharCode(65 + GRID_COLUMNS.findIndex((column) => column.key === key));
}

export const HIDDEN_COLUMNS_STORAGE_KEY = "application-tracker:hidden-columns";

// Hidden (not visible) keys are stored so that columns added later start visible.
export function readHiddenColumns(): ColumnKey[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(HIDDEN_COLUMNS_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return GRID_COLUMNS.filter((column) => column.hideable && stored.includes(column.key)).map((column) => column.key);
  } catch {
    return [];
  }
}

export function writeHiddenColumns(keys: ColumnKey[]): void {
  try {
    localStorage.setItem(HIDDEN_COLUMNS_STORAGE_KEY, JSON.stringify(keys));
  } catch {
    // Storage can be full or blocked; the choice then lasts until reload.
  }
}

export function useHiddenColumns() {
  const [hidden, setHidden] = useState<ColumnKey[]>(readHiddenColumns);

  function setColumnVisible(key: ColumnKey, visible: boolean) {
    const next = visible ? hidden.filter((item) => item !== key) : [...hidden.filter((item) => item !== key), key];
    setHidden(next);
    writeHiddenColumns(next);
  }

  return { hidden, setColumnVisible };
}
