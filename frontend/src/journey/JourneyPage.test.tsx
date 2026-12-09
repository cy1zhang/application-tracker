import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ApiError, getJourney } from "../api/client";
import { makeApplication } from "../test/fixtures";
import { JourneyPage } from "./JourneyPage";
import { layoutJourney, minRenderedWidth } from "./layout";
import { exampleJourney, fullLadderJourney } from "../test/journeyFixtures";
import { applyStyles, removeStyles } from "../test/mediaStyles";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, getJourney: vi.fn() };
});

const applications = ["a1", "a2", "a3", "a4", "a5", "a6", "a7"].map((id, index) => makeApplication({
  application_id: id, company: `Company ${index + 1}`, role: `Role ${index + 1}`,
}));

beforeEach(() => {
  window.history.replaceState(null, "", "/#/journey");
  vi.mocked(getJourney).mockResolvedValue(exampleJourney());
});

afterEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, "", "/");
});

async function renderPage() {
  render(<JourneyPage applications={applications} />);
  return screen.findByRole("group", { name: /Journey of/ });
}

test("draws the Sankey with labelled, counted nodes and an honest root", async () => {
  const chart = await renderPage();
  expect(screen.getByRole("heading", { level: 1, name: "Journey" })).toBeInTheDocument();
  expect(chart).toHaveAccessibleName("Journey of All cycles: 5 applications");
  expect(chart).toHaveAccessibleDescription(/All applications is every application in these filters with a known status/);
  expect(within(chart).getByRole("button", { name: "All applications: 5 applications" })).toBeInTheDocument();
  expect(within(chart).getByRole("button", { name: "Interviewing: 2 applications" })).toBeInTheDocument();
  expect(within(chart).getByRole("button", { name: "Interviewing → Offer: 1 application" })).toBeInTheDocument();
  expect(within(chart).getAllByRole("button", { name: /→/ })).toHaveLength(8);
  expect(chart.querySelector("title")).toHaveTextContent("Journey of All cycles: 5 applications");
  expect(screen.getByText(/1 still at Applied had no status change for 30\+ days\. 2 reached an interview; 1 reached an offer\./, { selector: "p" })).toBeInTheDocument();
  // 7 applications are in scope (5 drawn, 2 not shown) and their histories hold 7 changes: the CSV's two sections.
  expect(screen.getByText(/Source: status history of 7 applications \(5 in the chart\), 7 status changes, as of/)).toBeInTheDocument();
  expect(screen.getByText(/The CSV lists the same applications and changes\./)).toBeInTheDocument();
});

test("counts rows it can't place in labelled buckets, once each, and opens them in the grid", async () => {
  await renderPage();
  const notes = screen.getByRole("region", { name: "Not shown" });
  expect(notes).toHaveTextContent("2 applications not shown");
  expect(notes).toHaveTextContent("These rows have no recorded cycle or status, which the chart or its filters need, so they can't be placed (unknown values are never guessed). Each is counted once, under the first one missing.");
  expect(within(notes).queryByText(/role type/i)).not.toBeInTheDocument();
  fireEvent.click(within(notes).getByRole("button", { name: "Show 1 with unknown status in Applications" }));
  expect(window.location.hash).toBe("#/applications");
  expect(window.history.state.journeyFilter).toMatchObject({ ids: ["a6"], label: "Unknown status (not in Journey)" });
});

test("reads filters from the address, sends them, and writes changes back without new history", async () => {
  window.history.replaceState(null, "", "/#/journey?season=summer&year=2027&days=45");
  vi.mocked(getJourney).mockResolvedValue(exampleJourney({ no_response_days: 45 }));
  await renderPage();
  expect(getJourney).toHaveBeenLastCalledWith({ cycle_season: "summer", cycle_year: 2027, no_response_days: 45 });
  expect(screen.getByLabelText("Cycle")).toHaveValue("summer-2027");
  expect(screen.getByLabelText("No response after")).toHaveValue("45");
  expect(screen.getByRole("group", { name: /Journey of Summer 2027/ })).toBeInTheDocument();

  const lengthBefore = window.history.length;
  fireEvent.change(screen.getByLabelText("Role type"), { target: { value: "internship" } });
  fireEvent.change(screen.getByLabelText("Applied from"), { target: { value: "2026-08-01" } });
  await waitFor(() => expect(getJourney).toHaveBeenLastCalledWith({
    cycle_season: "summer", cycle_year: 2027, role_type: "internship", from: "2026-08-01", no_response_days: 45,
  }));
  expect(window.location.hash).toBe("#/journey?season=summer&year=2027&role=internship&from=2026-08-01&days=45");
  expect(window.history.length).toBe(lengthBefore);

  fireEvent.change(screen.getByLabelText("Cycle"), { target: { value: "" } });
  await waitFor(() => expect(window.location.hash).toBe("#/journey?role=internship&from=2026-08-01&days=45"));
});

test("invalid filters explain themselves instead of sending a request", async () => {
  await renderPage();
  const calls = vi.mocked(getJourney).mock.calls.length;
  fireEvent.change(screen.getByLabelText("No response after"), { target: { value: "0" } });
  expect(screen.getByLabelText("No response after")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByLabelText("No response after")).toHaveAccessibleDescription("Enter a whole number of days from 1 to 365.");
  // Like any invalid filter, the chart is hidden rather than left showing the previous value.
  expect(screen.queryByRole("group", { name: /Journey of/ })).not.toBeInTheDocument();
  expect(screen.getByText("Fix “No response after” to see the journey.")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("No response after"), { target: { value: "14" } });
  await waitFor(() => expect(getJourney).toHaveBeenLastCalledWith({ no_response_days: 14 }));

  fireEvent.change(screen.getByLabelText("Applied from"), { target: { value: "2026-12-01" } });
  fireEvent.change(screen.getByLabelText("Applied to"), { target: { value: "2026-11-01" } });
  expect(await screen.findByRole("alert")).toHaveTextContent("“From” must be on or before “To”.");
  expect(screen.queryByRole("group", { name: /Journey of/ })).not.toBeInTheDocument();
  expect(vi.mocked(getJourney).mock.calls.length).toBe(calls + 2);
});

test("selecting a band lists its applications and opens them in the grid", async () => {
  const chart = await renderPage();
  const band = within(chart).getByRole("button", { name: "Interviewing → Rejected after interview: 1 application" });
  fireEvent.click(band);
  expect(band).toHaveAttribute("aria-pressed", "true");
  const panel = screen.getByRole("complementary", { name: /Interviewing → Rejected after interview/ });
  expect(within(panel).getByRole("heading", { level: 2 })).toHaveTextContent("Interviewing → Rejected after interview · 1");
  expect(within(panel).getAllByRole("listitem")).toHaveLength(1);
  expect(within(panel).getByText("Company 4")).toBeInTheDocument();

  fireEvent.click(within(panel).getByRole("button", { name: "Show 1 in Applications" }));
  expect(window.location.hash).toBe("#/applications");
  expect(window.history.state.journeyFilter).toMatchObject({ ids: ["a4"], label: "Interviewing → Rejected after interview" });
});

test("nodes are selectable from the keyboard; a stage lists everyone who reached it", async () => {
  const chart = await renderPage();
  const node = within(chart).getByRole("button", { name: "Interviewing: 2 applications" });
  expect(node).toHaveAttribute("tabindex", "0");
  fireEvent.keyDown(node, { key: "Enter" });
  const panel = screen.getByRole("complementary", { name: /Interviewing/ });
  expect(within(panel).getAllByRole("listitem").map((item) => within(item).getByText(/^Company/).textContent)).toEqual(["Company 4", "Company 5"]);

  fireEvent.keyDown(within(chart).getByRole("button", { name: "All applications: 5 applications" }), { key: " " });
  expect(within(screen.getByRole("complementary", { name: /All applications/ })).getAllByRole("listitem")).toHaveLength(5);

  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
  expect(screen.getByRole("complementary", { name: "Selection" })).toHaveTextContent("Select a stage or band");
});

test("a table lists every flow with its count and can select it", async () => {
  await renderPage();
  const table = screen.getByRole("table", { name: /Every flow in the chart/ });
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows).toHaveLength(8);
  expect(rows.map((row) => row.textContent)).toContain("All applicationsNo response1");
  fireEvent.click(within(table).getByRole("button", { name: "Select All applications → No response" }));
  expect(within(table).getByRole("button", { name: "Select All applications → No response" }).closest("tr")).toHaveAttribute("aria-current", "true");
  expect(within(table).getAllByRole("row").filter((row) => row.hasAttribute("aria-current"))).toHaveLength(1);
  expect(screen.getByRole("complementary", { name: /All applications → No response/ })).toBeInTheDocument();
  expect(within(screen.getByRole("complementary", { name: /No response/ })).getByText("Still Applied with no status change for 30+ days.")).toBeInTheDocument();
});

test("keeps a selection across filter changes while it exists, and drops it when it doesn't", async () => {
  const chart = await renderPage();
  fireEvent.click(within(chart).getByRole("button", { name: "Interviewing → Offer: 1 application" }));
  const withoutOffer = exampleJourney();
  withoutOffer.links = withoutOffer.links.filter((link) => link.target !== "offer");
  withoutOffer.nodes = withoutOffer.nodes.filter((node) => node.id !== "offer");
  const extra = { application_id: "a2", changes: Array.from({ length: 4 }, (_, index) => ({ at: `2026-10-0${index + 1}T10:00:00Z`, from: null, to: "applied" as const, origin: "user" as const })) };
  vi.mocked(getJourney).mockResolvedValueOnce(exampleJourney({ status_history: [...exampleJourney().status_history, extra] })).mockResolvedValueOnce(withoutOffer);
  fireEvent.change(screen.getByLabelText("No response after"), { target: { value: "31" } });
  await screen.findByText(/11 status changes/);
  expect(screen.getByRole("complementary", { name: /Interviewing → Offer/ })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("No response after"), { target: { value: "32" } });
  await waitFor(() => expect(screen.getByRole("complementary", { name: "Selection" })).toBeInTheDocument());
});

test("an empty flow says so but still reports what isn't shown", async () => {
  vi.mocked(getJourney).mockResolvedValue({
    ...exampleJourney(), total: 2, flow_total: 0, status_event_count: 0,
    nodes: [{ ...exampleJourney().nodes[0], value: 0 }], links: [],
  });
  render(<JourneyPage applications={applications} />);
  expect(await screen.findByText("No applications with a known status match these filters.")).toBeInTheDocument();
  expect(screen.queryByRole("group", { name: /Journey of/ })).not.toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Not shown" })).toHaveTextContent("2 applications not shown");
});

test("a failed load can be retried", async () => {
  vi.mocked(getJourney).mockRejectedValueOnce(new ApiError(500, "Journey unavailable"));
  render(<JourneyPage applications={applications} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the journey: Journey unavailable");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
  expect(await screen.findByRole("group", { name: /Journey of/ })).toBeInTheDocument();
});

test("a skip link before the chart opens the table view and moves focus to it", async () => {
  await renderPage();
  const skip = screen.getByRole("button", { name: "Skip to table" });
  const chart = screen.getByRole("group", { name: /Journey of/ });
  expect(skip.compareDocumentPosition(chart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const details = screen.getByText(/^Table view/).closest("details")!;
  expect(details.open).toBe(false);
  fireEvent.click(skip);
  expect(details.open).toBe(true);
  expect(screen.getByRole("table", { name: /Every flow in the chart/ })).toHaveFocus();
});

test("offers the exports under the chart, using the page's filters", async () => {
  window.history.replaceState(null, "", "/#/journey?season=summer&year=2027");
  await renderPage();
  const region = screen.getByRole("region", { name: "Export" });
  expect(within(region).getAllByRole("button")).toHaveLength(4);
  expect(region.compareDocumentPosition(screen.getByText(/^Table view/))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

test("when nothing can be drawn the CSV export is still offered", async () => {
  vi.mocked(getJourney).mockResolvedValue({
    ...exampleJourney(), total: 2, flow_total: 0, status_event_count: 0,
    nodes: [{ ...exampleJourney().nodes[0], value: 0 }], links: [],
  });
  render(<JourneyPage applications={applications} />);
  const region = await screen.findByRole("region", { name: "Export" });
  expect(within(region).getAllByRole("button").map((button) => button.textContent)).toEqual(["Download CSV"]);
});

test("while new filters load, the previous journey is not shown, titled with the new filters, or exportable", async () => {
  const chart = await renderPage();
  expect(within(chart).getByRole("button", { name: "Interviewing → Offer: 1 application" })).toBeInTheDocument();
  let resolve!: (journey: ReturnType<typeof exampleJourney>) => void;
  vi.mocked(getJourney).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  fireEvent.change(screen.getByLabelText("Role type"), { target: { value: "internship" } });
  expect(await screen.findByRole("status")).toHaveTextContent("Loading journey");
  expect(screen.queryByRole("group", { name: /Journey of/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Export" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Show \d+ in Applications/ })).not.toBeInTheDocument();
  await act(async () => { resolve(exampleJourney({ flow_total: 4 })); });
  expect(await screen.findByRole("group", { name: /Journey of All cycles: 4 applications/ })).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Export" })).toBeInTheDocument();
});

test("the not-shown bucket names what is missing, per bucket", async () => {
  const journey = exampleJourney();
  vi.mocked(getJourney).mockResolvedValue({
    ...journey,
    excluded: journey.excluded.map((bucket) => ({ ...bucket, count: bucket.key === "unknown_status" ? 0 : bucket.count + (bucket.key === "unknown_role_type" ? 2 : bucket.key === "unknown_date" ? 3 : 0) })),
  });
  await renderPage();
  expect(screen.getByRole("region", { name: "Not shown" })).toHaveTextContent("These rows have no recorded cycle, role type or application date, which the chart or its filters need");
});

test("selecting a band moves focus to its selection panel's heading, and scrolls it up unless it is already near the top", async () => {
  vi.stubGlobal("innerWidth", 390);
  const chart = await renderPage();
  const scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView;
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ top: 1400, bottom: 1450, left: 0, right: 0, width: 0, height: 50, x: 0, y: 1400, toJSON: () => ({}) });
  fireEvent.click(within(chart).getByRole("button", { name: "Interviewing → Offer: 1 application" }));
  const heading = screen.getByRole("heading", { level: 2, name: /Interviewing → Offer/ });
  expect(heading).toHaveFocus();
  expect(scrollIntoView).toHaveBeenCalledOnce();
  expect(scrollIntoView.mock.instances[0]).toBe(heading);
  expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
  // Already near the top: focus moves, the page doesn't jump.
  rect.mockReturnValue({ top: 100, bottom: 150, left: 0, right: 0, width: 0, height: 50, x: 0, y: 100, toJSON: () => ({}) });
  scrollIntoView.mockClear();
  fireEvent.click(within(chart).getByRole("button", { name: "OA received → Interviewing: 1 application" }));
  expect(screen.getByRole("heading", { level: 2, name: /OA received → Interviewing/ })).toHaveFocus();
  expect(scrollIntoView).not.toHaveBeenCalled();
  rect.mockRestore();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  vi.unstubAllGlobals();
});

// Task 8.2 follow-up: at desktop widths the panel sits under the chart, below the fold; scrolling its heading to the
// top on every band click carried the chart off-screen.
test("at desktop widths selecting a band brings the panel just into view, and only when it is out of view", async () => {
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("innerHeight", 900);
  const chart = await renderPage();
  const scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView;
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ top: 1200, bottom: 1240, left: 0, right: 0, width: 0, height: 40, x: 0, y: 1200, toJSON: () => ({}) });
  try {
    fireEvent.click(within(chart).getByRole("button", { name: "Interviewing → Offer: 1 application" }));
    const heading = screen.getByRole("heading", { level: 2, name: /Interviewing → Offer/ });
    expect(heading).toHaveFocus();
    expect(scrollIntoView).toHaveBeenCalledOnce();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect(scrollIntoView.mock.instances[0]).toBe(screen.getByRole("complementary", { name: /Interviewing → Offer/ }));
    // In view, even low on the screen: focus moves, the page stays put.
    rect.mockReturnValue({ top: 700, bottom: 740, left: 0, right: 0, width: 0, height: 40, x: 0, y: 700, toJSON: () => ({}) });
    scrollIntoView.mockClear();
    fireEvent.click(within(chart).getByRole("button", { name: "OA received → Interviewing: 1 application" }));
    expect(screen.getByRole("heading", { level: 2, name: /OA received → Interviewing/ })).toHaveFocus();
    expect(scrollIntoView).not.toHaveBeenCalled();
  } finally {
    rect.mockRestore();
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    vi.unstubAllGlobals();
  }
});

test("selecting a flow in the table also moves focus to the panel; clearing the selection does not steal focus", async () => {
  await renderPage();
  fireEvent.click(screen.getByText(/^Table view/));
  fireEvent.click(screen.getByRole("button", { name: "Select All applications → No response" }));
  expect(screen.getByRole("heading", { level: 2, name: /All applications → No response/ })).toHaveFocus();
  const clear = screen.getByRole("button", { name: "Clear selection" });
  clear.focus();
  fireEvent.click(clear);
  expect(document.body).toHaveFocus();
});

test("a scroll cue under the chart tells narrow screens it moves sideways", async () => {
  await renderPage();
  const hint = screen.getByText("Scroll sideways to see the whole chart");
  expect(hint).toHaveAttribute("aria-hidden", "true");
  expect(hint.compareDocumentPosition(screen.getByRole("group", { name: /Journey of/ })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("the chart renders at least as wide as keeps its labels at 11px, scrolling inside its box (Task 7.3)", async () => {
  vi.mocked(getJourney).mockResolvedValue(fullLadderJourney());
  const chart = await renderPage();
  const layout = layoutJourney(fullLadderJourney());
  const width = minRenderedWidth(layout);
  // Task 8.2: narrow enough for the ~1,300px chart box of a 1440px desktop; still wider than any phone.
  expect(width).toBeGreaterThan(860);
  expect(width).toBeLessThanOrEqual(1300);
  expect(chart.style.minWidth).toBe(`${width}px`);
  // Never drawn larger than its own units (labels at most 12.5px), so a small journey doesn't grow tall.
  expect(chart.style.maxWidth).toBe(`${layout.width}px`);
  expect(chart.parentElement).toHaveClass("journey-sankey-scroll");
  expect(screen.getByText("Scroll sideways to see the whole chart")).toBeInTheDocument();
});

test("a long node label is drawn on two lines, its count after the last (Task 8.2)", async () => {
  vi.mocked(getJourney).mockResolvedValue(fullLadderJourney());
  const chart = await renderPage();
  const node = within(chart).getByRole("button", { name: "Withdrew after 3rd+ round: 1 application" });
  expect([...node.querySelectorAll("text tspan")].map((tspan) => tspan.textContent)).toEqual(["Withdrew after", "3rd+ round", "1"]);
  const offer = within(chart).getByRole("button", { name: "Offer: 14 applications" });
  expect([...offer.querySelectorAll("text tspan")].map((tspan) => tspan.textContent)).toEqual(["Offer", "14"]);
});

test("at desktop widths the Selection panel sits under the chart, so the chart gets the page's full width (Task 8.2)", async () => {
  applyStyles(1440);
  try {
    const chart = await renderPage();
    const body = chart.closest(".journey-body")!;
    expect(getComputedStyle(body).display).toBe("grid");
    expect(getComputedStyle(body).gridTemplateColumns).toBe("minmax(0, 1fr)");
    const panel = screen.getByRole("complementary", { name: "Selection" });
    expect(chart.closest(".journey-chart")!.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  } finally {
    removeStyles();
  }
});

test("the scroll cue is marked whenever the chart is measured wider than its box, at any screen width", async () => {
  const observed: Array<() => void> = [];
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { observed.push(callback); } observe() {} disconnect() {} });
  const scrollWidth = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(1700);
  const clientWidth = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(932);
  try {
    await renderPage();
    const hint = screen.getByText("Scroll sideways to see the whole chart");
    await waitFor(() => expect(hint).toHaveAttribute("data-overflowing"));
    clientWidth.mockReturnValue(1800);
    act(() => observed.forEach((callback) => callback()));
    await waitFor(() => expect(hint).not.toHaveAttribute("data-overflowing"));
  } finally {
    scrollWidth.mockRestore();
    clientWidth.mockRestore();
    vi.unstubAllGlobals();
  }
});

test("the not-shown buttons stay the same elements when applications reload, so focus and Tab order hold", async () => {
  const { rerender } = render(<JourneyPage applications={applications} />);
  await screen.findByRole("group", { name: /Journey of/ });
  const bucket = screen.getByRole("button", { name: "Show 1 with unknown cycle in Applications" });
  bucket.focus();
  await act(async () => { rerender(<JourneyPage applications={[...applications]} />); });
  await screen.findByRole("group", { name: /Journey of/ });
  expect(screen.getByRole("button", { name: "Show 1 with unknown cycle in Applications" })).toBe(bucket);
  expect(bucket).toHaveFocus();
});

test("Tab order after the filters is the not-shown buttons, then Skip to table, once the journey has loaded", async () => {
  await renderPage();
  const order = [...document.querySelectorAll<HTMLElement>("button, a[href], input, select, [tabindex='0']")]
    .filter((element) => !element.closest("svg"))
    .map((element) => element.getAttribute("aria-label") || element.textContent || element.id);
  const days = order.indexOf("journey-days");
  expect(order.slice(days + 1, days + 4)).toEqual(["Show 1 with unknown cycle in Applications", "Show 1 with unknown status in Applications", "Skip to table"]);
});
