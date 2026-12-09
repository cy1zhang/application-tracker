import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { listAiChanges, listApplicationEvents, updateApplication } from "../api/client";
import type { Application, ApplicationStatus } from "../api/types";
import { Sheet } from "../sheet/Sheet";
import { resetVisitSession } from "../sheet/visits";
import { makeApplication } from "../test/fixtures";

vi.mock("../api/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api/client")>(),
  listAiChanges: vi.fn(), listApplicationEvents: vi.fn(), updateApplication: vi.fn(),
}));

const COMPANY = "Synthetic Keyboard Company";
const ROLE = "Synthetic Systems Intern";
const SURFACES = ["grid", "inspector"] as const;
type Surface = typeof SURFACES[number];
const EARLY = [null, "applied", "oa_received"] as const;
const synthetic = (fields: Partial<Application> = {}) => makeApplication({
  application_id: "synthetic-row", company: COMPANY, role: ROLE,
  status: "interviewing", interview_round: 2, version: 7, ...fields,
});

beforeEach(() => {
  localStorage.clear();
  resetVisitSession();
  vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(listApplicationEvents).mockResolvedValue([]);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  localStorage.clear();
});

function renderSurface(surface: Surface, row = synthetic()) {
  let remote = row;
  vi.mocked(updateApplication).mockImplementation(async (identifier, patch) => {
    expect(identifier).toBe(remote.application_id);
    const { expected_version, ...changes } = patch;
    expect(expected_version).toBe(remote.version);
    remote = { ...remote, ...changes, version: remote.version + 1 };
    return remote;
  });
  function ReloadingSheet() {
    const [current, setCurrent] = useState(row);
    return <Sheet applications={[current]} reviews={[]} mode="live" onReload={async () => { setCurrent(remote); }} />;
  }
  render(<ReloadingSheet />);
  if (surface === "inspector") {
    fireEvent.click(screen.getByRole("button", { name: `Row actions for ${COMPANY} · ${ROLE}` }));
    fireEvent.click(screen.getByRole("button", { name: "Details and history" }));
  }
  return surface === "grid" ? screen.getByRole("table") : screen.getByRole("complementary", { name: `${COMPANY} ${ROLE}` });
}

function edit(scope: HTMLElement, label: string) {
  const button = within(scope).getByRole("button", { name: new RegExp(`^Edit ${label}:`) });
  button.focus();
  fireEvent.keyDown(button, { key: "Enter" });
  return within(scope).getByRole(label === "Status" ? "combobox" : label === "Interview round" ? "spinbutton" : "textbox", { name: label });
}

function saveWithKey(scope: HTMLElement, editor: HTMLElement, key: string) {
  fireEvent.keyDown(editor, { key });
  if (key === "Tab" && scope.tagName === "ASIDE") {
    // jsdom does not perform the browser's default Tab focus navigation. The
    // inspector saves on the resulting blur; grid Tab moves focus itself.
    within(scope).getByRole("button", { name: /^Edit Role type:/ }).focus();
  }
}

it.each(SURFACES.flatMap((surface) => ["Enter", "Tab"].map((key) => [surface, key] as const)))(
  "%s: Enter opens round editing, typing and %s saves with the current version",
  async (surface, key) => {
    const scope = renderSurface(surface);
    const editor = edit(scope, "Interview round");
    expect(editor).toHaveFocus();
    expect(editor).toHaveValue(2);
    fireEvent.change(editor, { target: { value: "3" } });
    saveWithKey(scope, editor, key);
    await waitFor(() => expect(updateApplication).toHaveBeenCalledExactlyOnceWith("synthetic-row", {
      expected_version: 7, interview_round: 3,
    }));
    await waitFor(() => expect(within(scope).queryByRole("spinbutton")).not.toBeInTheDocument());
    expect(within(scope).getByRole("button", { name: /^Edit Interview round: 3/ })).toBeInTheDocument();
    if (key === "Enter") expect(within(scope).getByRole("button", { name: /^Edit Interview round:/ })).toHaveFocus();
  },
);

it.each(SURFACES)("%s: Escape cancels a typed round and restores the edit button", async (surface) => {
  const scope = renderSurface(surface);
  const editor = edit(scope, "Interview round");
  fireEvent.change(editor, { target: { value: "4" } });
  fireEvent.keyDown(editor, { key: "Escape" });
  const button = within(scope).getByRole("button", { name: /^Edit Interview round: 2/ });
  expect(button).toHaveFocus();
  button.blur();
  await waitFor(() => expect(within(scope).queryByRole("spinbutton")).not.toBeInTheDocument());
  expect(updateApplication).not.toHaveBeenCalled();
  if (surface === "inspector") expect(scope).toBeVisible();
});

it.each(SURFACES.flatMap((surface) => EARLY.map((status) => [surface, status] as const)))(
  "%s: early status %s explains why a new round cannot save",
  async (surface, status) => {
    const scope = renderSurface(surface, synthetic({ status, interview_round: null }));
    const editor = edit(scope, "Interview round");
    fireEvent.change(editor, { target: { value: "1" } });
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(await within(scope).findByRole("alert")).toHaveTextContent("Set the status to Interviewing or later before adding a round.");
    expect(editor).toBeInTheDocument();
    expect(updateApplication).not.toHaveBeenCalled();
  },
);

it.each(SURFACES.flatMap((surface) => EARLY.map((status) => [surface, status] as const)))(
  "%s: retained round on early status %s permits an unchanged round and another field save",
  async (surface, status) => {
    const scope = renderSurface(surface, synthetic({ status, interview_round: 2 }));
    fireEvent.keyDown(edit(scope, "Interview round"), { key: "Enter" });
    expect(within(scope).queryByRole("spinbutton")).not.toBeInTheDocument();
    expect(updateApplication).not.toHaveBeenCalled();
    const role = edit(scope, "Role");
    fireEvent.change(role, { target: { value: "Synthetic Updated Role" } });
    fireEvent.keyDown(role, { key: "Enter" });
    await waitFor(() => expect(updateApplication).toHaveBeenCalledExactlyOnceWith("synthetic-row", {
      expected_version: 7, role: "Synthetic Updated Role",
    }));
    expect(within(scope).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(scope).getByRole("button", { name: /^Edit Interview round: 2/ })).toBeInTheDocument();
  },
);

it.each(SURFACES)("%s: badInput from typing 1e is unsaveable by Enter, Tab or blur", async (surface) => {
  const scope = renderSurface(surface);
  const editor = edit(scope, "Interview round");
  // Browsers expose an incomplete exponent as value="" and validity.badInput.
  // jsdom sanitizes it but does not implement that validity state, so supply it.
  Object.defineProperty(editor, "validity", { configurable: true, value: { badInput: true, valid: false } });
  fireEvent.input(editor, { target: { value: "1e" } });
  fireEvent.change(editor, { target: { value: "" } });
  fireEvent.keyDown(editor, { key: "Enter" });
  expect(await within(scope).findByRole("alert")).toHaveTextContent("Round must be a whole number from 1 to 99.");
  saveWithKey(scope, editor, "Tab");
  fireEvent.blur(editor);
  expect(updateApplication).not.toHaveBeenCalled();
  expect(editor).toBeInTheDocument();
});

const OUTCOMES = [
  ["offer_accepted", "Accepted offer"], ["offer_declined", "Declined offer"],
] as const;

it.each(SURFACES.flatMap((surface) => OUTCOMES.map(([status, label]) => [surface, status, label] as const)))(
  "%s: manually selecting %s saves and displays the %s chip",
  async (surface, status, label) => {
    const scope = renderSurface(surface);
    const editor = edit(scope, "Status");
    expect(within(editor).getByRole("option", { name: label })).toHaveValue(status);
    fireEvent.change(editor, { target: { value: status } });
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(updateApplication).toHaveBeenCalledExactlyOnceWith("synthetic-row", {
      expected_version: 7, status,
    }));
    await waitFor(() => expect(scope.querySelector(`.status-chip--${status}`)).toHaveTextContent(label));
  },
);

it("Active excludes both outcomes while totals count each outcome independently", () => {
  const statuses: (ApplicationStatus | null)[] = [
    null, "applied", "oa_received", "interviewing", "offer", "offer_accepted", "offer_declined", "rejected", "withdrawn",
  ];
  const rows = statuses.flatMap((status, index) => Array.from({ length: index + 1 }, (_, number) => synthetic({
    application_id: `synthetic-${index}-${number}`, company: `Synthetic Company ${index}-${number}`,
    status, interview_round: null,
  })));
  render(<Sheet applications={rows} reviews={[]} onReload={vi.fn()} mode="live" />);
  const totals = within(screen.getByRole("group", { name: "Status" }));
  expect(totals.getByRole("button", { name: "Accepted offer 6" })).toBeInTheDocument();
  expect(totals.getByRole("button", { name: "Declined offer 7" })).toBeInTheDocument();
  const quick = within(screen.getByRole("group", { name: "Quick filters" }));
  fireEvent.click(quick.getByRole("button", { name: "Active 12" }));
  const grid = screen.getByRole("table");
  expect(grid.querySelectorAll("tbody tr[data-application-id]")).toHaveLength(12);
  expect(grid.querySelector(".status-chip--offer_accepted")).toBeNull();
  expect(grid.querySelector(".status-chip--offer_declined")).toBeNull();
  expect(totals.getByRole("button", { name: "Accepted offer 6" })).toBeInTheDocument();
  expect(totals.getByRole("button", { name: "Declined offer 7" })).toBeInTheDocument();
});
