import { useState } from "react";

import { setAutoApplyMode } from "../api/client";
import type { AutoApplyMode } from "../api/types";
import { GmailConnection } from "../gmail/GmailConnection";
import { AiSettings } from "../settings/AiSettings";
import { PlanBanner } from "./PlanBanner";

type Props = {
  autoApplyMode?: AutoApplyMode;
  onSyncFinished?: () => Promise<void> | void;
  onModeChange?: (mode: AutoApplyMode) => void;
};

export function SettingsPanel({ autoApplyMode, onModeChange, onSyncFinished }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function turnOffTracking() {
    if (!window.confirm("Turn off automatic tracking? Existing applications will remain.")) return;
    setBusy(true);
    setError(null);
    try {
      const settings = await setAutoApplyMode("off");
      onModeChange?.(settings.auto_apply_mode);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not turn off automatic tracking.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="sheet-settings" aria-label="Settings panel">
      <h2>Settings</h2>
      <p>Automatic tracking creates and updates applications from recruiting emails, with a plan shown for your approval first.</p>
      {autoApplyMode === "off" && <PlanBanner mode="off" onModeChange={onModeChange} />}
      {(autoApplyMode === "on" || autoApplyMode === "plan") && <div>
        <button type="button" disabled={busy} onClick={() => void turnOffTracking()}>Turn off automatic tracking</button>
        {error && <p role="alert">{error}</p>}
      </div>}
      <GmailConnection onSyncFinished={onSyncFinished} />
      <AiSettings />
    </section>
  );
}
