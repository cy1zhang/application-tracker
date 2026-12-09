import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import type { AutoApplyMode } from "../api/types";
import { AutomationStatus } from "./AutomationStatus";

type Props = {
  email?: string | null;
  onSignOut?: () => void;
  mode: AutoApplyMode;
  /** See AutomationStatus: bumped when the AI queue may have changed. */
  revision: number;
  /** False while the account is being deleted or access is denied: no tracker controls then. */
  showStatus: boolean;
  /** Primary navigation slot (filled by the top-level navigation task). */
  navigation?: ReactNode;
};

export function TopBar({ email, onSignOut, mode, revision, showStatus, navigation }: Props) {
  return (
    <header className="top-bar">
      <span className="top-bar-wordmark">
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 22 22">
          <rect x="1" y="1" width="20" height="20" rx="5" className="top-bar-mark" />
          <path d="M6 8h10M6 11.5h10M6 15h6M9.5 5v13" className="top-bar-mark-lines" strokeWidth="1.4" fill="none" />
        </svg>
        <span className="top-bar-wordmark-text">Application Tracker</span>
      </span>
      {navigation && <nav className="top-bar-nav" aria-label="Primary">{navigation}</nav>}
      {showStatus && <AutomationStatus mode={mode} revision={revision} />}
      {onSignOut && <UserMenu email={email} onSignOut={onSignOut} />}
    </header>
  );
}

function UserMenu({ email, onSignOut }: { email?: string | null; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: MouseEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", closeOutside);
    return () => document.removeEventListener("mousedown", closeOutside);
  }, [open]);

  function closeOnEscape(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Escape" || !open) return;
    setOpen(false);
    toggle.current?.focus();
  }

  return (
    <div className="user-menu" ref={container} onKeyDown={closeOnEscape}>
      <button
        ref={toggle} type="button" className="user-menu-toggle" aria-label="Account menu"
        aria-expanded={open} aria-controls="user-menu-panel" onClick={() => setOpen((current) => !current)}
      >
        <span aria-hidden="true">{email?.charAt(0).toUpperCase() || "?"}</span>
      </button>
      {open && (
        <div id="user-menu-panel" className="user-menu-panel">
          {email && <p className="user-menu-email">{email}</p>}
          <button type="button" onClick={onSignOut}>Sign out</button>
        </div>
      )}
    </div>
  );
}
