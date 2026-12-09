import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { listAiChanges } from "../api/client";
import { Sheet } from "../sheet/Sheet";
import { makeApplication } from "../test/fixtures";
import { showInApplications } from "./gridFilter";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, listAiChanges: vi.fn() };
});

const acme = makeApplication({ application_id: "a", company: "Acme" });
const globex = makeApplication({ application_id: "b", company: "Globex", status: "interviewing" });

beforeEach(() => vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null }));
afterEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, "", "/");
});

test("a Journey selection in route state filters the grid, with a chip that clears it", async () => {
  window.history.replaceState({ journeyFilter: { id: "1", ids: ["b"], label: "Interviewing → Offer" } }, "", "/#/applications");
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  await act(async () => {});
  expect(screen.getByRole("cell", { name: "Globex" })).toBeInTheDocument();
  expect(screen.queryByRole("cell", { name: "Acme" })).not.toBeInTheDocument();
  expect(screen.getByText(/Showing/)).toHaveTextContent("Showing 1 from Journey: Interviewing → Offer");
  expect(screen.getByText("1 of 2 applications")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Clear Journey filter" }));
  expect(screen.getByRole("cell", { name: "Acme" })).toBeInTheDocument();
  expect(screen.queryByText(/from Journey/)).not.toBeInTheDocument();
});

test("a new Journey selection resets grid filters that would hide its rows", async () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  await act(async () => {});
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "globex" } });
  expect(screen.queryByRole("cell", { name: "Acme" })).not.toBeInTheDocument();
  act(() => showInApplications({ ids: ["a"], label: "No response" }));
  expect(screen.getByLabelText("Search")).toHaveValue("");
  expect(screen.getByRole("cell", { name: "Acme" })).toBeInTheDocument();
});

test("with a Journey filter active, quick-filter and status counts count only the picked rows", async () => {
  const rejected = makeApplication({ application_id: "c", company: "Initech", status: "rejected" });
  window.history.replaceState({ journeyFilter: { id: "1", ids: ["b"], label: "Interviewing" } }, "", "/#/applications");
  render(<Sheet applications={[acme, globex, rejected]} reviews={[]} onReload={vi.fn()} mode="live" />);
  await act(async () => {});
  const quick = screen.getByRole("group", { name: "Quick filters" });
  expect(within(quick).getByRole("button", { name: /^Active/ })).toHaveTextContent("Active 1");
  const totals = screen.getByRole("group", { name: "Status" });
  expect(within(totals).getByRole("button", { name: /^Applied/ })).toHaveTextContent("Applied 0");
  expect(within(totals).getByRole("button", { name: /^Interviewing/ })).toHaveTextContent("Interviewing 1");
  expect(within(totals).getByRole("button", { name: /^Rejected/ })).toHaveTextContent("Rejected 0");

  fireEvent.click(screen.getByRole("button", { name: "Clear Journey filter" }));
  expect(within(totals).getByRole("button", { name: /^Applied/ })).toHaveTextContent("Applied 1");
  expect(within(totals).getByRole("button", { name: /^Rejected/ })).toHaveTextContent("Rejected 1");
});
