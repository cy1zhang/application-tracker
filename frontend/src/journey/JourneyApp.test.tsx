import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import App from "../App";
import {
  getAiQueueStatus, getGmailConnection, getJourney, getSettings, listAiChanges, listAllApplications, listAllReviews,
} from "../api/client";
import { makeApplication } from "../test/fixtures";
import { exampleJourney } from "../test/journeyFixtures";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    getAiQueueStatus: vi.fn(), getGmailConnection: vi.fn(), getJourney: vi.fn(), getLatestSync: vi.fn(),
    getSettings: vi.fn(), listAiChanges: vi.fn(), listAllApplications: vi.fn(), listAllReviews: vi.fn(),
  };
});

const applications = ["a1", "a2", "a3", "a4", "a5", "a6", "a7"].map((id, index) => makeApplication({ application_id: id, company: `Company ${index + 1}` }));

beforeEach(() => {
  vi.mocked(listAllApplications).mockResolvedValue(applications);
  vi.mocked(listAllReviews).mockResolvedValue([]);
  vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(getGmailConnection).mockResolvedValue({ connected: false, email: null });
  vi.mocked(getAiQueueStatus).mockResolvedValue({ waiting: 0, requests_today: 0, daily_limit: 50, provider_ready: true });
  vi.mocked(getSettings).mockResolvedValue({
    available_providers: [], hugging_face_host: null, provider: null, key_hint: null, enabled: false,
    key_status: null, requests_today: 0, daily_limit: 50, usage_day: "2026-10-20",
  });
  vi.mocked(getJourney).mockResolvedValue(exampleJourney());
});

afterEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, "", "/");
});

test("Journey is in the primary navigation; a band opens its rows in the grid, and Back returns", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "Company 1" });
  const nav = screen.getByRole("navigation", { name: "Primary" });
  act(() => {
    window.history.pushState(null, "", within(nav).getByRole("link", { name: "Journey" }).getAttribute("href"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(within(nav).getByRole("link", { name: "Journey" })).toHaveAttribute("aria-current", "page");
  const chart = await screen.findByRole("group", { name: /Journey of/ });
  expect(screen.queryByRole("table", { name: /Every flow/ })).toBeInTheDocument();
  expect(screen.queryByRole("cell", { name: "Company 1" })).not.toBeInTheDocument();

  fireEvent.click(within(chart).getByRole("button", { name: "Interviewing: 2 applications" }));
  act(() => { fireEvent.click(screen.getByRole("button", { name: "Show 2 in Applications" })); });
  expect(within(nav).getByRole("link", { name: /^Applications/ })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("cell", { name: "Company 4" })).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "Company 5" })).toBeInTheDocument();
  expect(screen.queryByRole("cell", { name: "Company 1" })).not.toBeInTheDocument();
  expect(screen.getByText(/from Journey/)).toHaveTextContent("Showing 2 from Journey: Interviewing");

  act(() => {
    window.history.back();
  });
  await screen.findByRole("group", { name: /Journey of/ });
});
