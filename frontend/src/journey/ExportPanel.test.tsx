import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { makeApplication } from "../test/fixtures";
import { exampleJourney } from "../test/journeyFixtures";
import { ExportPanel } from "./ExportPanel";
import * as exportImage from "./exportImage";
import { DEFAULT_JOURNEY_FILTERS } from "./filters";
import { SANKEY, layoutJourney } from "./layout";

vi.mock("./exportImage", () => ({
  buildStandaloneSvg: vi.fn(async () => "<svg/>"),
  svgToPngBlob: vi.fn(async () => new Blob(["png"], { type: "image/png" })),
  downloadBlob: vi.fn(),
}));

// Local noon, so "data as of" is the same local day in every time zone.
const journey = exampleJourney({ as_of: new Date(2026, 11, 1, 12).toISOString() });
const applications = [makeApplication({ application_id: "a1", company: "Acme" })];

function renderPanel() {
  return render(
    <ExportPanel
      journey={journey} layout={layoutJourney(journey)} filters={DEFAULT_JOURNEY_FILTERS} scope="All cycles"
      title="Journey of All cycles: 5 applications" description="A description." applications={applications}
    />,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 7, 15, 0) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test("the four export actions are native buttons, enabled and in the tab order, in a named region", () => {
  renderPanel();
  const region = screen.getByRole("region", { name: "Export" });
  const buttons = within(region).getAllByRole("button");
  expect(buttons.map((button) => button.textContent)).toEqual(["Copy SankeyMATIC text", "Download SVG", "Download PNG", "Download CSV"]);
  for (const button of buttons) {
    expect(button.tagName).toBe("BUTTON");
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute("tabindex", "-1");
  }
  expect(within(region).getByRole("status")).toBeInTheDocument();
});

test("copy writes the SankeyMATIC text to the clipboard and announces it", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Copy SankeyMATIC text" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Copied SankeyMATIC text (8 flows, 5 applications in chart)."));
  const text = writeText.mock.calls[0][0] as string;
  expect(text).toContain("All applications [1] Interviewing\n");
  expect(text).toContain("// Filters: Cycle: All cycles; Role type: all;");
  expect(text).toContain("// Generated: 2026-12-07 (data as of 2026-12-01)");
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});

test("without a working clipboard, the text is shown selected and the announcement says to copy it", async () => {
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
  renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Copy SankeyMATIC text" }));
  const box = await screen.findByRole("textbox", { name: "SankeyMATIC text" });
  expect(box).toHaveAttribute("readonly");
  expect(box).toHaveFocus();
  expect((box as HTMLTextAreaElement).value).toContain("Interviewing [1] Offer");
  expect((box as HTMLTextAreaElement).selectionStart).toBe(0);
  expect((box as HTMLTextAreaElement).selectionEnd).toBe((box as HTMLTextAreaElement).value.length);
  expect(screen.getByRole("status")).toHaveTextContent("Could not use the clipboard. The text is selected below: press Ctrl+C or Cmd+C to copy it.");
});

test("a missing clipboard API takes the same fallback", async () => {
  vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
  renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Copy SankeyMATIC text" }));
  expect(await screen.findByRole("textbox", { name: "SankeyMATIC text" })).toBeInTheDocument();
});

test("SVG and PNG download with dated names and announce", async () => {
  renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Download SVG" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Downloaded journey-2026-12-07.svg: 5 applications in chart."));
  expect(exportImage.buildStandaloneSvg).toHaveBeenCalledWith(expect.objectContaining({
    title: "Journey of All cycles: 5 applications", description: "A description.",
    heading: { title: "Where 5 applications went", subtitle: "All cycles · No response after 30 days · Data as of 2026-12-01 · Exported 2026-12-07" },
  }));
  const [svgBlob, svgName] = vi.mocked(exportImage.downloadBlob).mock.calls[0];
  expect(svgName).toBe("journey-2026-12-07.svg");
  expect(svgBlob.type).toBe("image/svg+xml");

  fireEvent.click(screen.getByRole("button", { name: "Download PNG" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Downloaded journey-2026-12-07.png: 5 applications in chart."));
  expect(exportImage.svgToPngBlob).toHaveBeenCalledWith("<svg/>", layoutJourney(journey).width, layoutJourney(journey).height + SANKEY.exportHeader);
  expect(vi.mocked(exportImage.downloadBlob).mock.calls[1][1]).toBe("journey-2026-12-07.png");
});

test("a failed image export says so", async () => {
  vi.mocked(exportImage.svgToPngBlob).mockRejectedValueOnce(new Error("Could not create the PNG"));
  renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Download PNG" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Could not download the PNG: Could not create the PNG"));
  expect(exportImage.downloadBlob).not.toHaveBeenCalled();
});

test("CSV downloads with a byte-order mark for spreadsheets and announces the row count", async () => {
  renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Downloaded journey-2026-12-07.csv: 7 applications (5 in chart)."));
  const [blob, name] = vi.mocked(exportImage.downloadBlob).mock.calls[0];
  expect(name).toBe("journey-2026-12-07.csv");
  expect(blob.type).toBe("text/csv;charset=utf-8");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const csv = new TextDecoder().decode(bytes.slice(3));
  expect(csv).toMatch(/^application_id,company,/);
  expect(csv).toContain("\r\n\r\napplication_id,company,changed_at,from_status,to_status,origin\r\n");
});

test("each export computes its file name once: the announcement matches the file even if midnight passes", async () => {
  vi.mocked(exportImage.downloadBlob).mockImplementationOnce(() => vi.setSystemTime(new Date(2026, 11, 8, 0, 1)));
  renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Downloaded journey-2026-12-07.csv"));
  expect(vi.mocked(exportImage.downloadBlob).mock.calls[0][1]).toBe("journey-2026-12-07.csv");
});

test("when every application is drawn the messages do not repeat the count", async () => {
  const all = exampleJourney({ total: 5, excluded: exampleJourney().excluded.map((bucket) => ({ ...bucket, count: 0, application_ids: [] })) });
  render(
    <ExportPanel
      journey={all} layout={layoutJourney(all)} filters={DEFAULT_JOURNEY_FILTERS} scope="All cycles"
      title="Journey" description="A description." applications={applications}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Downloaded journey-2026-12-07.csv: 5 applications."));
});
