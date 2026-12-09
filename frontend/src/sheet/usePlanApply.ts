import { useCallback, useEffect, useRef, useState } from "react";

import { getSettings } from "../api/client";
import type { AutoApplyMode } from "../api/types";

export type PlanApply = {
  /** True from a queued apply until settings report "on" (or two minutes pass). */
  applying: boolean;
  error: string | null;
  /** Call once the apply request was accepted. */
  start: () => void;
};

/**
 * Watches a queued plan apply until the server switches tracking on. Owned by the always-mounted sheet, not the
 * plan banner, so leaving Applications doesn't cancel the check.
 */
export function usePlanApply(
  mode: AutoApplyMode,
  onModeChange: (mode: AutoApplyMode) => void,
  onApplied: () => Promise<void> | void,
): PlanApply {
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Callbacks change identity on most parent renders; reading them from a ref keeps the check from restarting.
  const callbacks = useRef({ onModeChange, onApplied });
  useEffect(() => { callbacks.current = { onModeChange, onApplied }; });

  // A timed-out apply's message belongs to that plan; once tracking leaves plan mode it no longer applies.
  useEffect(() => {
    if (mode !== "plan") setError(null);
  }, [mode]);

  useEffect(() => {
    if (!applying) return;
    if (mode !== "plan") {
      // Tracking was switched on or off elsewhere (e.g. Settings); there is nothing left to wait for.
      setApplying(false);
      return;
    }
    let cancelled = false;
    let checking = false;
    const interval = window.setInterval(() => {
      if (checking) return;
      checking = true;
      void getSettings().then(async (settings) => {
        if (cancelled || settings.auto_apply_mode !== "on") return;
        window.clearInterval(interval);
        window.clearTimeout(timeout);
        setApplying(false);
        callbacks.current.onModeChange("on");
        await callbacks.current.onApplied();
      }).catch(() => {
        // A transient settings error can be retried at the next interval.
      }).finally(() => {
        checking = false;
      });
    }, 5_000);
    const timeout = window.setTimeout(() => {
      cancelled = true;
      window.clearInterval(interval);
      setApplying(false);
      setError("Still applying. Reload to check the latest status.");
    }, 120_000);
    return () => { cancelled = true; window.clearInterval(interval); window.clearTimeout(timeout); };
  }, [applying, mode]);

  const start = useCallback(() => {
    setError(null);
    setApplying(true);
  }, []);

  return { applying, error, start };
}
