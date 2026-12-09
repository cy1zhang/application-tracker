import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ApiError, mergeApplication } from "../api/client";
import { makeApplication } from "../test/fixtures";
import { MergeForm } from "./MergeForm";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, mergeApplication: vi.fn() };
});

afterEach(() => vi.resetAllMocks());

/** Picks the duplicate from the form's row picker (default fixture rows share company and role). */
function choose(name = "Acme · Software Engineer Intern") {
  fireEvent.click(screen.getByRole("button", { name: `Choose ${name} as the duplicate` }));
}

test("requires a choice for a conflicting status before merging", async () => {
  const kept = makeApplication({ application_id: "keep", status: "applied", version: 2 });
  const duplicate = makeApplication({ application_id: "duplicate", status: "offer", version: 4 });
  vi.mocked(mergeApplication).mockResolvedValue(kept);
  render(
    <MergeForm retained={kept} candidates={[duplicate]} onMerged={vi.fn().mockResolvedValue(undefined)} onCancel={() => {}} />,
  );

  choose();
  fireEvent.click(screen.getByRole("button", { name: "Merge applications" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Choose a value for Status.");
  expect(mergeApplication).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText("Status"), { target: { value: "duplicate" } });
  fireEvent.click(screen.getByRole("button", { name: "Merge applications" }));
  expect(mergeApplication).toHaveBeenCalledWith("keep", {
    duplicate_id: "duplicate",
    expected_keep_version: 2,
    expected_duplicate_version: 4,
    resolutions: { status: "duplicate" },
  });
});

test("previews conflicting values and reloads after a stale version", async () => {
  const kept = makeApplication({ application_id: "keep", status: "applied" });
  const duplicate = makeApplication({ application_id: "duplicate", status: "offer" });
  vi.mocked(mergeApplication).mockRejectedValue(new ApiError(409, "Stale version"));
  const onReload = vi.fn().mockResolvedValue(undefined);
  render(<MergeForm retained={kept} candidates={[duplicate]} onMerged={vi.fn()} onReload={onReload} onCancel={() => {}} />);

  choose();
  expect(screen.getByRole("option", { name: "Keep: Applied" })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Duplicate: Offer" })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Status"), { target: { value: "keep" } });
  fireEvent.click(screen.getByRole("button", { name: "Merge applications" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Latest values are loaded");
  expect(onReload).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Status")).toHaveValue("");
});

test("previews known values copied into empty fields", () => {
  const kept = makeApplication({ application_id: "keep", season: null });
  const duplicate = makeApplication({ application_id: "duplicate", season: "summer" });
  render(<MergeForm retained={kept} candidates={[duplicate]} onMerged={vi.fn()} onCancel={() => {}} />);

  choose();
  expect(screen.getByText("Season: Unknown → Summer")).toBeInTheDocument();
});

// Task 8.2 (app-use p8): a 403-row select in no useful order, wider than the inspector, and focus left outside it.
const kestrel = makeApplication({ application_id: "keep", company: "Kestrel Security", role: "Security Engineering Intern – Detection Team (Summer 2027)" });
const kestrelTwin = makeApplication({ application_id: "twin", company: "Kestrel Security Inc.", role: "Detection Engineering Intern", season: null, year: null, status: "rejected" });
const northwind = makeApplication({ application_id: "nw", company: "Northwind Robotics", role: "Security Intern" });
const halcyon = makeApplication({ application_id: "hb", company: "Halcyon Bio", role: "Lab Software Intern" });

test("opens with focus in the row search and the company's other rows listed first, never the row itself", () => {
  render(<MergeForm retained={kestrel} candidates={[northwind, kestrel, halcyon, kestrelTwin]} onMerged={vi.fn()} onCancel={() => {}} />);

  const search = screen.getByRole("searchbox", { name: "Find the duplicate row" });
  expect(search).toHaveFocus();
  const listed = screen.getByRole("list", { name: "Other Kestrel Security rows" });
  expect(within(listed).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
    "Choose Kestrel Security Inc. · Detection Engineering Intern as the duplicate",
  ]);
  expect(within(listed).getByText("Detection Engineering Intern")).toBeInTheDocument();
  expect(within(listed).getByText("Cycle unknown · Applied Sep 20")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Choose Kestrel Security · / })).not.toBeInTheDocument();
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
});

test("searching finds any row by company or role, the same company's rows first, never the row itself", () => {
  render(<MergeForm retained={kestrel} candidates={[northwind, kestrel, halcyon, kestrelTwin]} onMerged={vi.fn()} onCancel={() => {}} />);
  const search = screen.getByRole("searchbox", { name: "Find the duplicate row" });

  fireEvent.change(search, { target: { value: "security" } });
  const results = screen.getByRole("list", { name: "Search results" });
  expect(within(results).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
    "Choose Kestrel Security Inc. · Detection Engineering Intern as the duplicate",
    "Choose Northwind Robotics · Security Intern as the duplicate",
  ]);
  fireEvent.change(search, { target: { value: "lab software" } });
  expect(within(screen.getByRole("list", { name: "Search results" })).getAllByRole("button")).toHaveLength(1);
  fireEvent.change(search, { target: { value: "zzz" } });
  expect(screen.getByText("No rows match “zzz”.")).toBeInTheDocument();
  // Enter in the search never submits the merge.
  fireEvent.keyDown(search, { key: "Enter" });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("a chosen row replaces the picker and can be changed; the merge call is unchanged", async () => {
  vi.mocked(mergeApplication).mockResolvedValue(kestrel);
  const onMerged = vi.fn().mockResolvedValue(undefined);
  render(<MergeForm retained={kestrel} candidates={[northwind, halcyon, kestrelTwin]} onMerged={onMerged} onCancel={() => {}} />);

  fireEvent.change(screen.getByRole("searchbox", { name: "Find the duplicate row" }), { target: { value: "northwind" } });
  choose("Northwind Robotics · Security Intern");
  expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  expect(within(screen.getByRole("list", { name: "Chosen duplicate" })).getByText("Northwind Robotics · Security Intern")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Change duplicate" }));
  const search = screen.getByRole("searchbox", { name: "Find the duplicate row" });
  expect(search).toHaveFocus();
  fireEvent.change(search, { target: { value: "" } });

  choose("Kestrel Security Inc. · Detection Engineering Intern");
  // Conflicts (company, role, status) need a choice; the first one takes focus.
  expect(screen.getByLabelText("Company")).toHaveFocus();
  for (const label of ["Company", "Role", "Status"]) fireEvent.change(screen.getByLabelText(label), { target: { value: "keep" } });
  fireEvent.click(screen.getByRole("button", { name: "Merge applications" }));
  expect(mergeApplication).toHaveBeenCalledWith("keep", {
    duplicate_id: "twin", expected_keep_version: 1, expected_duplicate_version: 1,
    resolutions: { company: "keep", role: "keep", status: "keep" },
  });
  await vi.waitFor(() => expect(onMerged).toHaveBeenCalledOnce());
});

test("with no other rows at the company it says so and points to the search", () => {
  render(<MergeForm retained={kestrel} candidates={[northwind, halcyon]} onMerged={vi.fn()} onCancel={() => {}} />);
  expect(screen.getByText("No other Kestrel Security rows. Search by company or role.")).toBeInTheDocument();
});
