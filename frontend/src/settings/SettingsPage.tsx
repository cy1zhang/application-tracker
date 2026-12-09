import { useState } from "react";

import { setAutoApplyMode } from "../api/client";
import type { AutoApplyMode } from "../api/types";
import { GmailConnection } from "../gmail/GmailConnection";
import { routeHref } from "../shell/routes";
import { PlanBanner } from "../sheet/PlanBanner";
import { AiSettings } from "./AiSettings";

type Props = {
  autoApplyMode: AutoApplyMode;
  onModeChange: (mode: AutoApplyMode) => void;
  email?: string | null;
  onSignOut?: () => void;
};

/** Settings page. Must render inside GmailSyncProvider (GmailConnection reads the shared sync state). */
export function SettingsPage({ autoApplyMode, onModeChange, email, onSignOut }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function turnOffTracking() {
    if (!window.confirm("Turn off automatic tracking? Existing applications will remain.")) return;
    setBusy(true);
    setError(null);
    try {
      const settings = await setAutoApplyMode("off");
      onModeChange(settings.auto_apply_mode);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not turn off automatic tracking.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="page settings-page" aria-labelledby="settings-title">
      <h1 id="settings-title">Settings</h1>
      <section className="settings-section" aria-labelledby="tracking-title">
        <h2 id="tracking-title">Automatic tracking</h2>
        <p>Automatic tracking creates and updates applications from recruiting emails, with a plan shown for your approval first.</p>
        {autoApplyMode === "off" && <>
          <p>Automatic tracking is off.</p>
          <PlanBanner mode="off" onModeChange={onModeChange} />
        </>}
        {autoApplyMode === "plan" && (
          <p>
            Automatic tracking is waiting for you to approve its plan.{" "}
            <a href={routeHref("applications")}>Review the plan on Applications</a>
          </p>
        )}
        {autoApplyMode === "on" && <p>Automatic tracking is on.</p>}
        {autoApplyMode !== "off" && <div>
          <button type="button" disabled={busy} onClick={() => void turnOffTracking()}>Turn off automatic tracking</button>
          {error && <p role="alert">{error}</p>}
        </div>}
      </section>
      <GmailConnection />
      <AiSettings />
      {(email || onSignOut) && (
        <section className="settings-section" aria-labelledby="account-title">
          <h2 id="account-title">Account</h2>
          {email && <p>Signed in as <strong>{email}</strong></p>}
          {onSignOut && <button type="button" onClick={onSignOut}>Sign out</button>}
        </section>
      )}
    </section>
  );
}
