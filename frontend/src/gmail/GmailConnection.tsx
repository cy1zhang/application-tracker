import { useEffect, useState } from "react";

import { disconnectGmail } from "../api/client";
import type { SyncRun } from "../api/types";
import { formatDateTime } from "../format/dates";
import { connectGmail, useGmailSync } from "./GmailSyncContext";

/** Settings detail for Gmail. Sync now, sync errors and retrying the status lookup live in the top bar only. */
export function GmailConnection() {
  const { connection: status, connectionError, run, syncBusy, reload } = useGmailSync();
  const [actionError, setActionError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const error = actionError ?? connectionError;

  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get("gmail");
    if (result === "connected") setMessage("Gmail connected.");
    if (result === "failed") setMessage("Gmail connection failed. Try again.");
    if (result !== null) {
      url.searchParams.delete("gmail");
      window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
    }
  }, []);

  async function connect() {
    setBusy(true);
    setActionError(null);
    try {
      await connectGmail();
    } catch {
      setActionError("Could not start Gmail connection. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!window.confirm("Disconnect Gmail? Existing tracker entries will remain.")) {
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      await disconnectGmail();
      await reload();
      setMessage("Gmail disconnected.");
    } catch {
      setActionError("Could not disconnect Gmail. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="gmail-connection" aria-labelledby="gmail-title">
      <div>
        <h2 id="gmail-title">Gmail connection</h2>
        {status?.connected ? (
          run?.status === "reconnect_required"
            ? <p>Gmail account: <strong>{status.email}</strong></p>
            : <p>Connected: <strong>{status.email}</strong></p>
        ) : status === null && error === null ? (
          <p>Loading Gmail status…</p>
        ) : status !== null ? (
          <p>Gmail is not connected.</p>
        ) : null}
        <p className="muted">
          In Google Testing mode, Gmail access may expire after seven days.
          Reconnect if access stops working.
        </p>
        {status?.connected && (
          <div className="sync-status">
            <p role="status">{syncLabel(run)}</p>
            {run?.last_success_at && (
              <p className="muted">Last successful sync: {formatDateTime(run.last_success_at)}</p>
            )}
          </div>
        )}
        {message && <p role="alert">{message}</p>}
        {error && <p role="alert" className="error">{error}</p>}
      </div>
      <div className="gmail-actions">
        {status === null ? null : status.connected ? (
          <>
            {run?.status === "reconnect_required" && (
              <button type="button" onClick={() => void connect()} disabled={busy || syncBusy}>
                Reconnect Gmail
              </button>
            )}
            <button type="button" onClick={() => void disconnect()} disabled={busy || syncBusy}>
              Disconnect Gmail
            </button>
          </>
        ) : (
          <button type="button" onClick={() => void connect()} disabled={busy}>
            Connect Gmail
          </button>
        )}
      </div>
    </section>
  );
}

function syncLabel(run: SyncRun | null): string {
  if (run === null) return "No sync has run yet.";
  const count = `${run.processed_count} messages processed`;
  switch (run.status) {
    case "pending": return `Sync queued (${count}).`;
    case "running": return `Syncing (${count}).`;
    case "completed": return `Sync complete (${count}).`;
    case "partial": return `Sync stopped after ${run.processed_count} messages. Try again.`;
    case "reconnect_required": return "Gmail access expired. Reconnect Gmail to sync again.";
    case "failed": return "Sync could not finish. Try again.";
  }
}
