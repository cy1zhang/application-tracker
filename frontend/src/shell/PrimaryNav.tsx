import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";

import { ROUTES, routeHref, type Route } from "./routes";

type Props = {
  current: Route;
  /** Counts shown beside a page's name; a missing count (e.g. still loading) shows nothing. */
  counts: Partial<Record<Route, number>>;
};

/**
 * Page links. In the compact top bar (see styles.css) they sit behind a "Menu" disclosure button that names the
 * current page; on wider screens the button is hidden and the links show inline. One list serves both layouts.
 */
export function PrimaryNav({ current, counts }: Props) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const shownRoute = useRef(current);
  const currentLabel = ROUTES.find((route) => route.path === current)?.label;
  const pending = counts["needs-you"] ?? 0;

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: MouseEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", closeOutside);
    return () => document.removeEventListener("mousedown", closeOutside);
  }, [open]);

  // A page chosen from the open menu closes it; focus goes to the button (now naming that page) rather than to a
  // link that is about to be hidden.
  useLayoutEffect(() => {
    if (shownRoute.current === current) return;
    shownRoute.current = current;
    if (!open) return;
    setOpen(false);
    if (container.current?.contains(document.activeElement)) toggle.current?.focus();
  }, [current, open]);

  function closeOnEscape(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Escape" || !open) return;
    setOpen(false);
    toggle.current?.focus();
  }

  function closeWhenFocusLeaves(event: FocusEvent<HTMLDivElement>) {
    const next = event.relatedTarget as Node | null;
    if (next !== null && !event.currentTarget.contains(next)) setOpen(false);
  }

  return (
    <div className="nav-menu" ref={container} data-open={open ? "" : undefined} onKeyDown={closeOnEscape} onBlur={closeWhenFocusLeaves}>
      <button
        ref={toggle} type="button" className="nav-menu-toggle" aria-expanded={open} aria-controls={listId}
        aria-label={`Menu, ${currentLabel}${pending > 0 ? `, Needs you ${pending} pending` : ""}`}
        onClick={() => setOpen((value) => !value)}
      >
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6">
          <path d="M2 3.5h10M2 7h10M2 10.5h10" />
        </svg>
        <span className="nav-menu-current">{currentLabel}</span>
        {/* Worded, so the number beside the page's name isn't read as that page's count. */}
        {pending > 0 && <span className="nav-badge nav-badge--accent">Needs you {pending}</span>}
      </button>
      <ul id={listId} className="nav-list">
        {ROUTES.map(({ path, label }) => {
          const count = counts[path];
          const needsYou = path === "needs-you";
          const name = count === undefined ? undefined : `${label} (${count}${needsYou ? " pending" : ""})`;
          return (
            <li key={path}>
              <a
                className="nav-link" href={routeHref(path)} aria-label={name}
                aria-current={path === current ? "page" : undefined}
              >
                {label}
                {count !== undefined && (
                  <span className={needsYou ? `nav-badge${count > 0 ? " nav-badge--accent" : ""}` : "nav-count"}>
                    {count}
                  </span>
                )}
              </a>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
