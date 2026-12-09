import { useEffect, useState, type ReactNode } from "react";

import { getAiQueueStatus } from "../api/client";
import type { AiQueueStatus, AutoApplyMode, SyncRun } from "../api/types";
import { formatDate, formatRelative } from "../format/dates";
import { connectGmail, isSyncActive, useGmailSync, type GmailSync } from "../gmail/GmailSyncContext";
import { routeHref } from "./routes";

type Props = {
  mode: AutoApplyMode;
  /** Bumped by the app whenever AI work may have changed the queue (sync finished, AI change undone, …). */
  revision: number;
};

type Tone = "neutral" | "warn";
type SyncView = { headline: ReactNode; detail?: string; tone: Tone; action: "sync" | "reconnect" | "connect" | "retry" | null };

/**
 * Words the compact top bar (≤ 560 px) hides visually; `wide` ones are also hidden in the one-row bar (≥ 1440 px),
 * where the status has little room. Screen readers always read the full text.
 */
function Long({ wide = false, children }: { wide?: boolean; children: ReactNode }) {
  return <span className={wide ? "automation-long automation-long--wide" : "automation-long"}>{children}</span>;
}

/** Marks a warning in the compact top bar, where the shortened text alone may not say it. */
function WarnIcon() {
  return (
    <svg className="automation-warn-icon" aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4">
      <path d="M6 1.5 11 10.5H1Z" strokeLinejoin="round" /><path d="M6 5v2.5M6 9v.01" strokeLinecap="round" />
    </svg>
  );
}

export function AutomationStatus({ mode, revision }: Props) {
  const sync = useGmailSync();
  const [connectError, setConnectError] = useState<string | null>(null);
  const view = syncView(sync);

  async function connect() {
    setConnectError(null);
    try {
      await connectGmail();
    } catch {
      setConnectError("Could not start Gmail connection. Try again.");
    }
  }

  return (
    <div className="automation-status">
      {view && (
        <div className={`automation-sync automation-sync--${view.tone}`}>
          <span role="status" aria-label="Sync status">
            <span className="automation-sync-headline">{view.headline}</span>
            {view.detail && <span className="automation-sync-detail"> · {view.detail}</span>}
          </span>
          {/* The compact bar hides "access expired"; the name keeps it (and starts with the visible word). */}
          {view.action === "reconnect" && (
            <button type="button" aria-label="Reconnect Gmail, access expired" onClick={() => void connect()}>Reconnect</button>
          )}
          {view.action === "connect" && <button type="button" onClick={() => void connect()}>Connect Gmail</button>}
          {view.action === "retry" && (
            <button type="button" aria-label="Retry Gmail status" onClick={() => void sync.reload()}>Retry</button>
          )}
        </div>
      )}
      {view?.action === "sync" && (
        <button type="button" onClick={() => void sync.startSync()} disabled={sync.syncBusy || isSyncActive(sync.run)}>
          Sync now
        </button>
      )}
      {sync.syncError && <span role="alert" className="automation-error">{sync.syncError}</span>}
      {connectError && <span role="alert" className="automation-error">{connectError}</span>}
      <AiQueueSummary mode={mode} revision={revision} />
    </div>
  );
}

function syncView({ connection, connectionError, run }: GmailSync): SyncView | null {
  if (connection === null) {
    return connectionError ? { headline: "Gmail status unavailable", tone: "neutral", action: "retry" } : null;
  }
  if (!connection.connected) return { headline: "Gmail not connected", tone: "neutral", action: "connect" };
  if (!run) return { headline: "No sync yet", tone: "neutral", action: "sync" };
  switch (run.status) {
    case "pending":
    case "running":
      return { headline: "Syncing…", tone: "neutral", action: "sync" };
    case "completed":
      return { headline: `Synced ${formatRelative(run.last_success_at ?? run.completed_at)}`, tone: "neutral", action: "sync" };
    case "partial":
      return { headline: "Sync incomplete", detail: lastSynced(run), tone: "warn", action: "sync" };
    case "failed":
      return { headline: "Sync failed", detail: lastSynced(run), tone: "warn", action: "sync" };
    case "reconnect_required":
      return {
        // Same words as Settings: the account is still linked, but Google no longer accepts its access.
        // Compact: "Gmail" beside Reconnect in the warning pill, so the AI notice fits on the same line.
        headline: <>Gmail<Long> access expired</Long></>,
        detail: run.last_success_at ? `last sync ${formatDate(run.last_success_at)}` : undefined,
        tone: "warn",
        action: "reconnect",
      };
  }
}

function lastSynced(run: SyncRun): string | undefined {
  return run.last_success_at ? `synced ${formatRelative(run.last_success_at)}` : undefined;
}

function AiQueueSummary({ mode, revision }: { mode: AutoApplyMode; revision: number }) {
  const [status, setStatus] = useState<AiQueueStatus | null>(null);

  // Mode is a dependency (not just on/off): applying a plan (plan → on) changes the queue.
  useEffect(() => {
    if (mode === "off") {
      setStatus(null);
      return;
    }
    let cancelled = false;
    getAiQueueStatus().then((next) => { if (!cancelled) setStatus(next); }).catch(() => {});
    return () => { cancelled = true; };
  }, [mode, revision]);

  if (status === null) return null;
  let text: ReactNode;
  let tone: Tone = "neutral";
  if (status.waiting === 0) {
    text = `AI ${status.requests_today} of ${status.daily_limit} today`;
  } else {
    const waiting = <>{status.waiting} waiting<Long wide> for AI</Long></>;
    if (!status.provider_ready) {
      // The queue status doesn't say why (no key, AI turned off, key rejected, or the provider isn't offered by this
      // deployment); Settings shows which, so link there instead of guessing.
      text = <>{waiting} · <a href={routeHref("settings")}><Long>AI can't run, see</Long> Settings</a></>;
      tone = "warn";
    } else if (status.requests_today >= status.daily_limit) {
      text = <>{waiting} · limit<Long> of {status.daily_limit}</Long> reached<Long>, resumes tomorrow (UTC)</Long></>;
      tone = "warn";
    } else {
      text = <>{waiting} · {status.requests_today} of {status.daily_limit}<Long> requests</Long> today</>;
    }
  }
  return <span role="status" aria-label="AI queue" className={`automation-ai automation-ai--${tone}`}>{tone === "warn" && <WarnIcon />}{text}</span>;
}
