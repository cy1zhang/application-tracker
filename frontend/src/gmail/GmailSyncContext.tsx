import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import {
  ApiError,
  getGmailConnection,
  getLatestSync,
  startGmailConnection,
  startSync as requestSync,
  type GmailConnectionStatus,
} from "../api/client";
import type { SyncRun } from "../api/types";
import { navigateToGoogle } from "./navigation";

const ACTIVE_POLL_MS = 15_000;
const IDLE_POLL_MS = 60_000;

export type GmailSync = {
  connection: GmailConnectionStatus | null;
  connectionError: string | null;
  run: SyncRun | null;
  syncError: string | null;
  syncBusy: boolean;
  reload: () => Promise<void>;
  startSync: () => Promise<void>;
};

const GmailSyncContext = createContext<GmailSync | null>(null);

export function isSyncActive(run: SyncRun | null): boolean {
  return run?.status === "pending" || run?.status === "running";
}

/** Starts the existing Google consent flow; callers report failures themselves. */
export async function connectGmail(): Promise<void> {
  const { authorization_url } = await startGmailConnection();
  navigateToGoogle(authorization_url);
}

/** One owner of Gmail connection and sync-run state, so the top bar and Settings share a single poller. */
export function GmailSyncProvider({ children, onSyncFinished }: {
  children: ReactNode;
  onSyncFinished?: () => Promise<void> | void;
}) {
  const [connection, setConnection] = useState<GmailConnectionStatus | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [run, setRun] = useState<SyncRun | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const previousRun = useRef<SyncRun | null>(null);

  useEffect(() => {
    const previous = previousRun.current;
    previousRun.current = run;
    if (isSyncActive(previous) && run && !isSyncActive(run)) void onSyncFinished?.();
  }, [run, onSyncFinished]);

  async function loadSync() {
    try {
      setRun(await getLatestSync());
      setSyncError(null);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 404) setRun(null);
      else setSyncError("Could not load sync status.");
    }
  }

  async function reload() {
    setConnectionError(null);
    try {
      const next = await getGmailConnection();
      setConnection(next);
      if (next.connected) {
        await loadSync();
      } else {
        setRun(null);
        setSyncError(null);
      }
    } catch {
      setConnectionError("Could not load Gmail connection status.");
    }
  }

  async function startSync() {
    setSyncBusy(true);
    setSyncError(null);
    try {
      setRun(await requestSync());
    } catch {
      setSyncError("Could not start sync. Try again.");
    } finally {
      setSyncBusy(false);
    }
  }

  useEffect(() => { void reload(); }, []);

  useEffect(() => {
    if (!connection?.connected) return;
    const timer = window.setInterval(
      () => { void loadSync(); },
      isSyncActive(run) ? ACTIVE_POLL_MS : IDLE_POLL_MS,
    );
    return () => window.clearInterval(timer);
  }, [connection?.connected, run?.status]);

  return (
    <GmailSyncContext.Provider value={{ connection, connectionError, run, syncError, syncBusy, reload, startSync }}>
      {children}
    </GmailSyncContext.Provider>
  );
}

export function useGmailSync(): GmailSync {
  const value = useContext(GmailSyncContext);
  if (value === null) throw new Error("useGmailSync must be used inside GmailSyncProvider");
  return value;
}
