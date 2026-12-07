import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { makeApplication } from "../test/fixtures";
import { JourneyFilterChip, inJourneyFilter, showInApplications, useJourneyGridFilter } from "./gridFilter";

afterEach(() => window.history.replaceState(null, "", "/"));

test("Show in Applications opens the grid in a new history entry carrying the ids", () => {
  const lengthBefore = window.history.length;
  const hashChanges = vi.fn();
  window.addEventListener("hashchange", hashChanges);
  showInApplications({ ids: ["a", "b"], label: "Interviewing → Offer" });
  window.removeEventListener("hashchange", hashChanges);
  expect(window.location.hash).toBe("#/applications");
  expect(window.history.length).toBe(lengthBefore + 1);
  expect(window.history.state.journeyFilter).toMatchObject({ ids: ["a", "b"], label: "Interviewing → Offer" });
  expect(hashChanges).toHaveBeenCalledOnce();
});

test("the filter follows route state: shown on navigation, kept on reload, gone on Back", () => {
  window.history.replaceState(null, "", "/#/journey");
  const onApplied = vi.fn();
  const { result, unmount } = renderHook(() => useJourneyGridFilter(onApplied));
  expect(result.current.filter).toBeNull();

  act(() => showInApplications({ ids: ["a"], label: "No response" }));
  expect(result.current.filter).toMatchObject({ ids: ["a"], label: "No response" });
  expect(onApplied).toHaveBeenCalledOnce();
  unmount();

  // Reload: the browser keeps history.state for the entry; it is read at mount and isn't a new filter.
  const reloaded = renderHook(() => useJourneyGridFilter(onApplied));
  expect(reloaded.result.current.filter).toMatchObject({ ids: ["a"] });
  expect(onApplied).toHaveBeenCalledOnce();

  act(() => {
    window.history.replaceState(null, "", "/#/journey");
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
  });
  expect(reloaded.result.current.filter).toBeNull();
});

test("clearing replaces the entry's state without adding history", () => {
  const { result } = renderHook(() => useJourneyGridFilter());
  act(() => showInApplications({ ids: ["a"], label: "Offer" }));
  const lengthBefore = window.history.length;
  act(() => result.current.clear());
  expect(result.current.filter).toBeNull();
  expect(window.history.state?.journeyFilter).toBeUndefined();
  expect(window.history.length).toBe(lengthBefore);
  expect(window.location.hash).toBe("#/applications");
});

test("filters applications to the ids, keeping their order", () => {
  const rows = ["a", "b", "c"].map((id) => makeApplication({ application_id: id }));
  expect(inJourneyFilter(rows, null)).toBe(rows);
  expect(inJourneyFilter(rows, { id: "1", ids: ["c", "a", "gone"], label: "x" }).map((row) => row.application_id)).toEqual(["a", "c"]);
});

test("the chip says how many rows came from which flow and clears", () => {
  const onClear = vi.fn();
  render(<JourneyFilterChip filter={{ id: "1", ids: ["a", "b", "c"], label: "Interviewing → Rejected after interview" }} shown={2} onClear={onClear} />);
  expect(screen.getByRole("status")).toHaveTextContent("Showing 2 from Journey: Interviewing → Rejected after interview (1 no longer in your list)");
  fireEvent.click(screen.getByRole("button", { name: "Clear Journey filter" }));
  expect(onClear).toHaveBeenCalledOnce();
});

test("Back then Forward to the same pick restores it without resetting the grid again", () => {
  window.history.replaceState(null, "", "/#/journey");
  const onApplied = vi.fn();
  const { result } = renderHook(() => useJourneyGridFilter(onApplied));
  act(() => showInApplications({ ids: ["a"], label: "Offer" }));
  const picked = window.history.state;
  expect(onApplied).toHaveBeenCalledOnce();
  act(() => {
    window.history.replaceState(null, "", "/#/journey");
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
  });
  expect(result.current.filter).toBeNull();
  act(() => {
    window.history.replaceState(picked, "", "/#/applications");
    window.dispatchEvent(new PopStateEvent("popstate", { state: picked }));
  });
  expect(result.current.filter).toMatchObject({ ids: ["a"] });
  expect(onApplied).toHaveBeenCalledOnce();

  act(() => showInApplications({ ids: ["b"], label: "Interviewing" }));
  expect(onApplied).toHaveBeenCalledTimes(2);
});
