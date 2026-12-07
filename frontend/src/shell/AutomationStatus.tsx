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
type SyncView = { headline: string; detail?: string; tone: Tone; action: "sync" | "reconnect" | "connect" | "retry" | null };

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
          {view.action === "reconnect" && <button type="button" onClick={() => void connect()}>Reconnect</button>}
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
        headline: "Gmail access expired",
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
    const waiting = `${status.waiting} waiting for AI`;
    if (!status.provider_ready) {
      // The queue status doesn't say why (no key, AI turned off, key rejected, or the provider isn't offered by this
      // deployment); Settings shows which, so link there instead of guessing.
      text = <>{waiting} · <a href={routeHref("settings")}>AI can't run, see Settings</a></>;
      tone = "warn";
    } else if (status.requests_today >= status.daily_limit) {
      text = `${waiting} · limit of ${status.daily_limit} reached, resumes tomorrow (UTC)`;
      tone = "warn";
    } else {
      text = `${waiting} · ${status.requests_today} of ${status.daily_limit} requests today`;
    }
  }
  return <span role="status" aria-label="AI queue" className={`automation-ai automation-ai--${tone}`}>{text}</span>;
}
