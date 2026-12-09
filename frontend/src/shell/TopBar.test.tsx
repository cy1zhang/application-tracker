import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { getGmailConnection } from "../api/client";
import { GmailSyncProvider } from "../gmail/GmailSyncContext";
import { TopBar } from "./TopBar";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, getGmailConnection: vi.fn(), getAiQueueStatus: vi.fn() };
});

beforeEach(() => {
  vi.mocked(getGmailConnection).mockResolvedValue({ connected: false, email: null });
});

afterEach(() => vi.resetAllMocks());

function renderTopBar(props: Partial<ComponentProps<typeof TopBar>> = {}) {
  return render(
    <GmailSyncProvider>
      <TopBar mode="off" revision={0} showStatus {...props} />
    </GmailSyncProvider>,
  );
}

test("shows the wordmark and the always-visible automation status", async () => {
  renderTopBar();
  expect(screen.getByRole("banner")).toHaveTextContent("Application Tracker");
  expect(await screen.findByRole("status", { name: "Sync status" })).toHaveTextContent("Gmail not connected");
});

test("renders a primary navigation slot only when navigation is provided", () => {
  const { unmount } = renderTopBar();
  expect(screen.queryByRole("navigation", { name: "Primary" })).not.toBeInTheDocument();
  unmount();

  renderTopBar({ navigation: <a href="#sheet">Sheet</a> });
  expect(screen.getByRole("navigation", { name: "Primary" })).toContainElement(screen.getByRole("link", { name: "Sheet" }));
});

test("hides the automation status when the shell asks it to", () => {
  renderTopBar({ showStatus: false });
  expect(screen.queryByRole("status", { name: "Sync status" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Sync now" })).not.toBeInTheDocument();
});

test("user menu shows the email and signs out", () => {
  const signOut = vi.fn();
  renderTopBar({ email: "owner@example.test", onSignOut: signOut });
  const account = screen.getByRole("button", { name: "Account menu" });
  expect(account).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("button", { name: "Sign out" })).not.toBeInTheDocument();

  fireEvent.click(account);
  expect(account).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("owner@example.test")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(signOut).toHaveBeenCalledOnce();
});

test("user menu closes on Escape and returns focus to its button", () => {
  renderTopBar({ email: "owner@example.test", onSignOut: vi.fn() });
  const account = screen.getByRole("button", { name: "Account menu" });
  fireEvent.click(account);
  fireEvent.keyDown(screen.getByRole("button", { name: "Sign out" }), { key: "Escape" });
  expect(screen.queryByRole("button", { name: "Sign out" })).not.toBeInTheDocument();
  expect(account).toHaveFocus();
});

test("user menu closes on an outside click", () => {
  renderTopBar({ email: "owner@example.test", onSignOut: vi.fn() });
  fireEvent.click(screen.getByRole("button", { name: "Account menu" }));
  fireEvent.mouseDown(document.body);
  expect(screen.queryByRole("button", { name: "Sign out" })).not.toBeInTheDocument();
});

test("has no user menu without a sign-out handler", () => {
  renderTopBar();
  expect(screen.queryByRole("button", { name: "Account menu" })).not.toBeInTheDocument();
});
