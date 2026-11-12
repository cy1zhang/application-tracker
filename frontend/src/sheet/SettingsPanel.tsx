import type { AutoApplyMode } from "../api/types";
import { GmailConnection } from "../gmail/GmailConnection";
import { AiSettings } from "../settings/AiSettings";
import { PlanBanner } from "./PlanBanner";

type Props = {
  autoApplyMode?: AutoApplyMode;
  onModeChange?: (mode: AutoApplyMode) => void;
};

export function SettingsPanel({ autoApplyMode, onModeChange }: Props) {
  return (
    <section className="sheet-settings" aria-label="Settings panel">
      {autoApplyMode === "off" && <PlanBanner mode="off" onModeChange={onModeChange} />}
      <GmailConnection />
      <AiSettings />
    </section>
  );
}
