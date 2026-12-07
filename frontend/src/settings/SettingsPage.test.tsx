import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { getGmailConnection, getSettings, setAutoApplyMode } from "../api/client";
import type { AutoApplyMode } from "../api/types";
import { GmailSyncProvider } from "../gmail/GmailSyncContext";
import { SettingsPage } from "./SettingsPage";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, getGmailConnection: vi.fn(), getSettings: vi.fn(), setAutoApplyMode: vi.fn() };
});

beforeEach(() => {
  vi.mocked(getGmailConnection).mockResolvedValue({ connected: false, email: null });
  vi.mocked(getSettings).mockResolvedValue({
    available_providers: [], hugging_face_host: null, provider: null, key_hint: null, enabled: false,
    key_status: null, requests_today: 0, daily_limit: 50, usage_day: "2026-10-20",
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

function Harness({ initial, onSignOut, email }: { initial: AutoApplyMode; onSignOut?: () => void; email?: string }) {
  const [mode, setMode] = useState(initial);
  return <SettingsPage autoApplyMode={mode} onModeChange={setMode} email={email} onSignOut={onSignOut} />;
}

function renderSettings(initial: AutoApplyMode, props: { onSignOut?: () => void; email?: string } = {}) {
  return render(<Harness initial={initial} {...props} />, { wrapper: GmailSyncProvider });
}

test("is a page with tracking, Gmail, AI and account sections", async () => {
  const onSignOut = vi.fn();
  renderSettings("off", { email: "owner@example.test", onSignOut });
  expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Automatic tracking" })).toBeInTheDocument();
  expect(screen.getByText("Automatic tracking creates and updates applications from recruiting emails, with a plan shown for your approval first.")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: /gmail/i })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "AI assistance" })).toBeInTheDocument();
  const account = screen.getByRole("region", { name: "Account" });
  expect(account).toHaveTextContent("owner@example.test");
  fireEvent.click(within(account).getByRole("button", { name: "Sign out" }));
  expect(onSignOut).toHaveBeenCalledOnce();
  expect(screen.queryByRole("heading", { name: "Danger zone" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Delete account" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Analyze with Ollama" })).not.toBeInTheDocument();
  await screen.findByText("Gmail is not connected.");
});

test("has no account section without a signed-in session", () => {
  renderSettings("off");
  expect(screen.queryByRole("region", { name: "Account" })).not.toBeInTheDocument();
});

test("off mode offers to start tracking with a plan first", async () => {
  vi.mocked(setAutoApplyMode).mockResolvedValue({ auto_apply_mode: "plan" });
  renderSettings("off");
  expect(screen.getByText("Automatic tracking is off.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Start automatic tracking (plan first)" }));
  expect(await screen.findByRole("link", { name: "Review the plan on Applications" })).toHaveAttribute("href", "#/applications");
  expect(setAutoApplyMode).toHaveBeenCalledWith("plan");
});

test("plan mode points to the plan on Applications instead of repeating it", () => {
  renderSettings("plan");
  expect(screen.getByText(/waiting for you to approve its plan/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Review the plan on Applications" })).toHaveAttribute("href", "#/applications");
  expect(screen.queryByRole("button", { name: "Review plan" })).not.toBeInTheDocument();
});

test.each(["on", "plan"] as const)("turning off %s tracking requires confirmation and updates the visible mode", async (mode) => {
  vi.mocked(setAutoApplyMode).mockResolvedValue({ auto_apply_mode: "off" });
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  renderSettings(mode);
  fireEvent.click(screen.getByRole("button", { name: "Turn off automatic tracking" }));
  expect(setAutoApplyMode).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Turn off automatic tracking" }));
  expect(await screen.findByRole("button", { name: "Start automatic tracking (plan first)" })).toBeInTheDocument();
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(setAutoApplyMode).toHaveBeenCalledWith("off");
  expect(screen.getByText("Automatic tracking is off.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Turn off automatic tracking" })).not.toBeInTheDocument();
});

test("failed turn off keeps automatic tracking enabled and offers retry", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.mocked(setAutoApplyMode).mockRejectedValueOnce(new Error("Settings unavailable")).mockResolvedValue({ auto_apply_mode: "off" });
  renderSettings("on");
  expect(screen.getByText("Automatic tracking is on.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Turn off automatic tracking" }));
  expect(await screen.findByText("Settings unavailable")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Turn off automatic tracking" }));
  expect(await screen.findByRole("button", { name: "Start automatic tracking (plan first)" })).toBeInTheDocument();
});
