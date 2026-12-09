import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { listAiChanges, mergeApplication, updateApplication } from "../api/client";
import type { ApplicationValues } from "../api/types";
import { Sheet } from "../sheet/Sheet";
import { SheetGrid } from "../sheet/SheetGrid";
import { resetVisitSession } from "../sheet/visits";
import { makeApplication } from "../test/fixtures";
import { ApplicationForm } from "./ApplicationForm";
import { FIELD_LABELS, STATUS_LABELS, formatFieldValue } from "./labels";
import { MergeForm } from "./MergeForm";
import { StatusChip } from "./StatusChip";
import { ACTIVE_STATUSES, STATUS_KEYS, roundAllowed, statusLabelWithRound } from "./statuses";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, listAiChanges: vi.fn(), updateApplication: vi.fn(), mergeApplication: vi.fn() };
});

beforeEach(() => {
  localStorage.clear();
  resetVisitSession();
  vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null });
});

afterEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
});

// ------------------------------------------------------------ labels and chips

test("offer outcomes have labels and sit after Offer in status order", () => {
  expect(STATUS_LABELS.offer_accepted).toBe("Accepted offer");
  expect(STATUS_LABELS.offer_declined).toBe("Declined offer");
  expect(STATUS_KEYS).toEqual([
    "applied", "oa_received", "interviewing", "offer", "offer_accepted", "offer_declined", "rejected", "withdrawn", "unknown",
  ]);
  expect(formatFieldValue("status", "offer_declined")).toBe("Declined offer");
  expect(FIELD_LABELS.interview_round).toBe("Interview round");
  expect(formatFieldValue("interview_round", 2)).toBe("2");
  expect(formatFieldValue("interview_round", null)).toBe("Unknown");
});

test("an interviewing row with a known round reads as that round; other rows keep their status label", () => {
  expect(statusLabelWithRound("interviewing", 2)).toBe("Interview · round 2");
  expect(statusLabelWithRound("interviewing", null)).toBe("Interviewing");
  expect(statusLabelWithRound("rejected", 2)).toBe("Rejected");
  expect(statusLabelWithRound(null, null)).toBe("Unknown");
});

test("rounds belong to interviewing and every status that can follow it", () => {
  expect(["applied", "oa_received", null].map((status) => roundAllowed(status as never))).toEqual([false, false, false]);
  expect((["interviewing", "offer", "offer_accepted", "offer_declined", "rejected", "withdrawn"] as const).every(roundAllowed)).toBe(true);
});

test.each([
  ["offer_accepted", "Accepted offer"],
  ["offer_declined", "Declined offer"],
] as const)("status chip for %s shows its label in its own style", (status, label) => {
  render(<StatusChip status={status} />);
  expect(screen.getByText(label)).toHaveClass("status-chip", `status-chip--${status}`);
});

test("the status chip shows the interview round when it is known", () => {
  render(<StatusChip status="interviewing" round={3} />);
  expect(screen.getByText("Interview · round 3")).toHaveClass("status-chip--interviewing");
});

// ------------------------------------------------------------ totals and filters

const accepted = makeApplication({ application_id: "acc", company: "Larkspur Capital", status: "offer_accepted", interview_round: 3, updated_at: "2026-12-06T09:00:00Z" });
const declined = makeApplication({ application_id: "dec", company: "Tessellate AI", status: "offer_declined", updated_at: "2026-12-05T09:00:00Z" });
const interviewing = makeApplication({ application_id: "int", company: "Kestrel Security", status: "interviewing", interview_round: 2, updated_at: "2026-12-04T09:00:00Z" });
const unknownRound = makeApplication({ application_id: "unk", company: "Meridian Grid", status: "interviewing", updated_at: "2026-12-03T09:00:00Z" });
const applied = makeApplication({ application_id: "app", company: "Brightwater Health", status: "applied", updated_at: "2026-12-02T09:00:00Z" });

test("the totals bar counts offer outcomes; Active leaves them out because the pipeline has ended", () => {
  render(<Sheet applications={[accepted, declined, interviewing, unknownRound, applied]} reviews={[]} onReload={vi.fn()} mode="live" />);
  const totals = within(screen.getByRole("group", { name: "Status" }));
  expect(totals.getByRole("button", { name: /Accepted offer/ })).toHaveTextContent("Accepted offer 1");
  expect(totals.getByRole("button", { name: /Declined offer/ })).toHaveTextContent("Declined offer 1");
  expect(ACTIVE_STATUSES).not.toContain("offer_accepted");
  expect(ACTIVE_STATUSES).not.toContain("offer_declined");
  const quick = within(screen.getByRole("group", { name: "Quick filters" }));
  expect(quick.getByRole("button", { name: /Active/ })).toHaveTextContent("Active 2");

  fireEvent.click(totals.getByRole("button", { name: /Accepted offer/ }));
  const rows = within(screen.getByRole("table")).getAllByRole("row").filter((row) => row.querySelector("td"));
  expect(rows.map((row) => row.querySelector("td")?.textContent)).toEqual(["Larkspur Capital"]);
});

// ------------------------------------------------------------ grid round cell

function renderGrid(rows = [interviewing, unknownRound, applied]) {
  const onReload = vi.fn().mockResolvedValue(undefined);
  render(<SheetGrid applications={rows} sortKey="updated_at" direction="desc" onSort={vi.fn()} onSelect={vi.fn()} onReload={onReload} />);
  return { onReload };
}

function roundCell(company: string) {
  const row = within(screen.getByRole("table")).getAllByRole("row").find((item) => item.querySelector("td")?.textContent === company)!;
  return row.querySelector<HTMLElement>("td.sheet-col-interview_round")!;
}

test("the Round column follows Status; unknown rounds read Unknown and rounds before interviewing read not applicable", () => {
  renderGrid();
  const headers = within(screen.getByRole("table")).getAllByRole("columnheader").map((header) => header.textContent);
  expect(headers.slice(headers.indexOf("Status"), headers.indexOf("Status") + 2)).toEqual(["Status", "Round"]);

  expect(within(roundCell("Kestrel Security")).getByRole("button", { name: "Edit Interview round: 2 (Kestrel Security · Software Engineer Intern)" })).toHaveTextContent("2");
  expect(within(roundCell("Meridian Grid")).getByRole("button")).toHaveTextContent("Unknown");
  expect(roundCell("Meridian Grid")).toHaveAttribute("data-unknown");
  expect(within(roundCell("Brightwater Health")).getByRole("button", { name: /^Edit Interview round: Not applicable/ })).toHaveTextContent("–");
  expect(roundCell("Brightwater Health")).not.toHaveAttribute("data-unknown");
  // The status chip carries the round too, and the cell's name includes the chip's text.
  expect(screen.getByText("Interview · round 2")).toHaveClass("status-chip--interviewing");
  expect(screen.getByRole("button", { name: "Edit Status: Interview · round 2 (Kestrel Security · Software Engineer Intern)" })).toBeInTheDocument();
});

test("editing the round saves only interview_round with the expected version", async () => {
  vi.mocked(updateApplication).mockResolvedValue({ ...unknownRound, interview_round: 2, version: 2 });
  const { onReload } = renderGrid();
  fireEvent.click(within(roundCell("Meridian Grid")).getByRole("button"));
  const editor = within(roundCell("Meridian Grid")).getByRole("spinbutton", { name: "Interview round" });
  fireEvent.change(editor, { target: { value: "2" } });
  fireEvent.keyDown(editor, { key: "Enter" });

  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("unk", { expected_version: 1, interview_round: 2 }));
  await waitFor(() => expect(onReload).toHaveBeenCalledOnce());
});

test("clearing the round saves null (unknown), never a default", async () => {
  vi.mocked(updateApplication).mockResolvedValue({ ...interviewing, interview_round: null, version: 2 });
  renderGrid();
  fireEvent.click(within(roundCell("Kestrel Security")).getByRole("button"));
  const editor = within(roundCell("Kestrel Security")).getByRole("spinbutton", { name: "Interview round" });
  fireEvent.change(editor, { target: { value: "" } });
  fireEvent.keyDown(editor, { key: "Enter" });

  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("int", { expected_version: 1, interview_round: null }));
});

test.each([
  ["Brightwater Health", "1", "Set the status to Interviewing or later before adding a round."],
  ["Meridian Grid", "0", "Round must be a whole number from 1 to 99."],
  ["Meridian Grid", "2.5", "Round must be a whole number from 1 to 99."],
])("an invalid round on %s (%s) is not saved", (company, value, message) => {
  renderGrid();
  fireEvent.click(within(roundCell(company)).getByRole("button"));
  const editor = within(roundCell(company)).getByRole("spinbutton", { name: "Interview round" });
  fireEvent.change(editor, { target: { value } });
  fireEvent.keyDown(editor, { key: "Enter" });

  expect(within(roundCell(company)).getByRole("alert")).toHaveTextContent(message);
  expect(updateApplication).not.toHaveBeenCalled();
});

test("the status editor offers the offer outcomes", () => {
  renderGrid([interviewing]);
  const statusCell = screen.getByRole("table").querySelector<HTMLElement>("td.sheet-col-status")!;
  fireEvent.click(within(statusCell).getByRole("button"));
  const options = within(within(statusCell).getByRole("combobox", { name: "Status" })).getAllByRole("option").map((option) => option.textContent);
  expect(options).toEqual(["Unknown", "Applied", "OA received", "Interviewing", "Offer", "Accepted offer", "Declined offer", "Rejected", "Withdrawn"]);
});

// ------------------------------------------------------------ form and merge

function renderForm(onSubmit = vi.fn<(values: ApplicationValues) => Promise<void>>().mockResolvedValue(undefined)) {
  render(<ApplicationForm submitLabel="Create application" onSubmit={onSubmit} onCancel={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Company"), { target: { value: "Larkspur Capital" } });
  fireEvent.change(screen.getByLabelText("Role"), { target: { value: "Quant Intern" } });
  return onSubmit;
}

test("the application form records a round from interviewing on and leaves it unknown when blank", async () => {
  const onSubmit = renderForm();
  fireEvent.change(screen.getByLabelText("Status"), { target: { value: "offer_accepted" } });
  fireEvent.change(screen.getByLabelText("Interview round"), { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: "Create application" }));

  await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ status: "offer_accepted", interview_round: 3 })));
});

test("the application form refuses a round before interviewing", async () => {
  const onSubmit = renderForm();
  fireEvent.change(screen.getByLabelText("Status"), { target: { value: "applied" } });
  fireEvent.change(screen.getByLabelText("Interview round"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Create application" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Set the status to Interviewing or later before adding a round.");
  expect(onSubmit).not.toHaveBeenCalled();
});

test("merging asks which round to keep when both rows know a different one", () => {
  const kept = makeApplication({ application_id: "keep", status: "interviewing", interview_round: 2, version: 2 });
  const duplicate = makeApplication({ application_id: "duplicate", status: "interviewing", interview_round: 3, version: 4 });
  vi.mocked(mergeApplication).mockResolvedValue(kept);
  render(<MergeForm retained={kept} candidates={[duplicate]} onMerged={vi.fn().mockResolvedValue(undefined)} onCancel={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Choose Acme · Software Engineer Intern as the duplicate" }));
  fireEvent.click(screen.getByRole("button", { name: "Merge applications" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Choose a value for Interview round.");
  fireEvent.change(screen.getByLabelText("Interview round"), { target: { value: "duplicate" } });
  fireEvent.click(screen.getByRole("button", { name: "Merge applications" }));
  expect(mergeApplication).toHaveBeenCalledWith("keep", expect.objectContaining({ resolutions: { interview_round: "duplicate" } }));
});

// ------------------------------------------------------------ 7.2: unchanged rounds and unreadable numbers

/** A number input reports text it cannot parse ("1e", "-") as "" with validity.badInput set. */
function typeUnreadable(input: HTMLElement) {
  Object.defineProperty(input, "validity", { configurable: true, value: { badInput: true, valid: false } });
  fireEvent.input(input, { target: { value: "" } });
  fireEvent.change(input, { target: { value: "" } });
}

// A row corrected back to Applied keeps its round (status changes never clear it).
const keptRound = makeApplication({ application_id: "kept", company: "Quarry Labs", status: "applied", interview_round: 2 });

test("the round cell saves an edit-free round on an early status without re-checking it", async () => {
  renderGrid([keptRound]);
  fireEvent.click(within(roundCell("Quarry Labs")).getByRole("button"));
  const editor = within(roundCell("Quarry Labs")).getByRole("spinbutton", { name: "Interview round" });
  fireEvent.keyDown(editor, { key: "Enter" });

  await waitFor(() => expect(within(roundCell("Quarry Labs")).queryByRole("spinbutton")).not.toBeInTheDocument());
  expect(within(roundCell("Quarry Labs")).queryByRole("alert")).not.toBeInTheDocument();
  expect(updateApplication).not.toHaveBeenCalled();
});

test("the round cell still refuses a new round on an early status", () => {
  renderGrid([keptRound]);
  fireEvent.click(within(roundCell("Quarry Labs")).getByRole("button"));
  const editor = within(roundCell("Quarry Labs")).getByRole("spinbutton", { name: "Interview round" });
  fireEvent.change(editor, { target: { value: "3" } });
  fireEvent.keyDown(editor, { key: "Enter" });

  expect(within(roundCell("Quarry Labs")).getByRole("alert")).toHaveTextContent("Set the status to Interviewing or later before adding a round.");
  expect(updateApplication).not.toHaveBeenCalled();
});

test("the edit form saves other fields of a row that holds a round at an early status", async () => {
  const onSubmit = vi.fn<(values: ApplicationValues) => Promise<void>>().mockResolvedValue(undefined);
  render(<ApplicationForm initial={keptRound} submitLabel="Save" onSubmit={onSubmit} onCancel={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Role"), { target: { value: "Data Platform Intern" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ role: "Data Platform Intern", status: "applied", interview_round: 2 })));
});

test("an unreadable round in the cell is not saved as unknown", () => {
  renderGrid([interviewing]);
  fireEvent.click(within(roundCell("Kestrel Security")).getByRole("button"));
  const editor = within(roundCell("Kestrel Security")).getByRole("spinbutton", { name: "Interview round" });
  typeUnreadable(editor);
  fireEvent.keyDown(editor, { key: "Enter" });

  expect(within(roundCell("Kestrel Security")).getByRole("alert")).toHaveTextContent("Round must be a whole number from 1 to 99.");
  expect(updateApplication).not.toHaveBeenCalled();
});

test("an unreadable year in the cycle cell is not saved as unknown", () => {
  renderGrid([makeApplication({ application_id: "cyc", company: "Halcyon Bio", season: "summer", year: 2027 })]);
  const cycleCell = screen.getByRole("table").querySelector<HTMLElement>("td.sheet-col-cycle")!;
  fireEvent.click(within(cycleCell).getByRole("button"));
  typeUnreadable(within(cycleCell).getByRole("spinbutton", { name: "Year" }));
  fireEvent.keyDown(within(cycleCell).getByRole("spinbutton", { name: "Year" }), { key: "Enter" });

  expect(within(cycleCell).getByRole("alert")).toHaveTextContent("Year must be a whole number.");
  expect(updateApplication).not.toHaveBeenCalled();
});

test.each([
  ["Interview round", "Round must be a whole number from 1 to 99."],
  ["Year", "Year must be a whole number."],
])("an unreadable %s in the form is not submitted as unknown", async (label, message) => {
  const onSubmit = renderForm();
  fireEvent.change(screen.getByLabelText("Status"), { target: { value: "interviewing" } });
  typeUnreadable(screen.getByLabelText(label));
  fireEvent.click(screen.getByRole("button", { name: "Create application" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  expect(onSubmit).not.toHaveBeenCalled();
});
