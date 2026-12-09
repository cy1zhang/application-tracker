import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { GRID_COLUMNS, type ColumnKey } from "./columns";

type Props = {
  hidden: readonly ColumnKey[];
  onChange: (key: ColumnKey, visible: boolean) => void;
};

export function ColumnChooser({ hidden, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const visibleCount = GRID_COLUMNS.length - hidden.length;

  useEffect(() => {
    if (!open) return;
    function closeOutside(event: MouseEvent) {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", closeOutside);
    return () => document.removeEventListener("mousedown", closeOutside);
  }, [open]);

  function closeOnEscape(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    setOpen(false);
    trigger.current?.focus();
  }

  return (
    <div className="column-chooser" ref={container} onKeyDown={closeOnEscape}>
      <button ref={trigger} type="button" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => setOpen((current) => !current)}>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="2" y="2.5" width="12" height="11" rx="1.5" /><path d="M6 2.5v11M10 2.5v11" /></svg>
        Columns {visibleCount} of {GRID_COLUMNS.length}
      </button>
      {open && (
        <fieldset id={panelId} className="column-chooser-panel">
          <legend>Show columns</legend>
          {GRID_COLUMNS.map((column) => (
            <label key={column.key}>
              <input type="checkbox" checked={!hidden.includes(column.key)} disabled={!column.hideable} onChange={(event) => onChange(column.key, event.target.checked)} />
              {column.label}
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}
