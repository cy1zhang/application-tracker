import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { exampleJourney } from "../test/journeyFixtures";
import { buildStandaloneSvg, downloadBlob, svgToPngBlob } from "./exportImage";
import { layoutJourney } from "./layout";

const STYLE = `
  .journey-chart { background-color: rgb(250, 250, 250); }
  .journey-band { fill: rgb(10, 20, 30); fill-opacity: 0.8; }
  .journey-band[data-tone="rejected"] { fill: rgb(200, 0, 0); }
  .journey-node rect { fill: rgb(1, 2, 3); }
  .journey-node text { fill: rgb(4, 5, 6); font-size: 12.5px; font-weight: 400; stroke: rgb(255, 255, 255); stroke-width: 4px; paint-order: stroke; }
  .journey-label-name { font-weight: 600; }
  .journey-sankey { font-family: Inter, sans-serif; }
`;
const input = () => ({
  layout: layoutJourney(exampleJourney()), title: "Journey of All cycles: 5 applications", description: "How the applications went.",
});

let style: HTMLStyleElement;
beforeEach(() => {
  style = document.createElement("style");
  style.textContent = STYLE;
  document.head.append(style);
});
afterEach(() => {
  style.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("the standalone SVG keeps its title and description and needs no external CSS", async () => {
  const text = await buildStandaloneSvg(input());
  const svg = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
  expect(svg.localName).toBe("svg");
  expect(svg.getAttribute("xmlns")).toBe("http://www.w3.org/2000/svg");
  expect(svg.querySelector(":scope > title")?.textContent).toBe("Journey of All cycles: 5 applications");
  expect(svg.querySelector(":scope > desc")?.textContent).toBe("How the applications went.");
  expect(svg.getAttribute("aria-labelledby")).toBe(svg.querySelector(":scope > title")?.id);
  expect(svg.getAttribute("viewBox")).toMatch(/^0 0 \d+ \d+$/);
  expect(svg.getAttribute("width")).toBe(String(layoutJourney(exampleJourney()).width));
  expect(text).not.toMatch(/\bclass=|var\(|<style|tabindex|aria-pressed|role="button"|data-/);
});

test("fills, strokes and fonts are inlined from the page's styles, with the surface as background", async () => {
  const svg = new DOMParser().parseFromString(await buildStandaloneSvg(input()), "image/svg+xml").documentElement;
  const background = svg.querySelector(":scope > rect")!;
  expect(background.getAttribute("fill")).toBe("rgb(250, 250, 250)");
  const bands = [...svg.querySelectorAll("path")];
  expect(bands).toHaveLength(8);
  expect(bands.filter((band) => band.getAttribute("style")?.includes("fill: rgb(200, 0, 0)"))).toHaveLength(2);
  expect(bands.filter((band) => band.getAttribute("style")?.includes("fill: rgb(10, 20, 30)"))).toHaveLength(6);
  expect(bands[0].getAttribute("style")).toContain("fill-opacity: 0.8");
  expect(svg.querySelector("rect[style]")?.getAttribute("style")).toContain("fill: rgb(1, 2, 3)");
  const label = svg.querySelector("text")!;
  expect(label.getAttribute("style")).toContain("fill: rgb(4, 5, 6)");
  expect(label.getAttribute("style")).toContain("paint-order: stroke");
  expect(label.getAttribute("style")).toContain("stroke: rgb(255, 255, 255)");
  expect(svg.querySelector("tspan")?.getAttribute("style")).toContain("font-weight: 600");
  expect(svg.getAttribute("style")).toContain("font-family: Inter, sans-serif");
  // Nothing is dimmed or highlighted: the export is the plain chart.
  expect(svg.querySelectorAll("[data-selection], [data-highlighted]")).toHaveLength(0);
});

function stubCanvas(blob: Blob | null) {
  const context = { fillRect: vi.fn(), scale: vi.fn(), drawImage: vi.fn(), fillStyle: "" };
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const toBlob = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback) { callback(blob); });
  const created = vi.fn(() => "blob:svg");
  const revoked = vi.fn();
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked }));
  class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(value: string) { this.source = value; queueMicrotask(() => this.onload?.()); }
    source = "";
  }
  vi.stubGlobal("Image", FakeImage);
  return { context, getContext, toBlob, created, revoked };
}

test("PNG draws the SVG onto a canvas at 2x and returns the canvas blob", async () => {
  const png = new Blob(["png"], { type: "image/png" });
  const { context, toBlob, created, revoked } = stubCanvas(png);
  const result = await svgToPngBlob("<svg/>", 1120, 500);
  expect(result).toBe(png);
  expect(created).toHaveBeenCalledOnce();
  expect((created.mock.calls[0] as unknown as [Blob])[0].type).toBe("image/svg+xml");
  expect(context.scale).toHaveBeenCalledWith(2, 2);
  expect(context.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1120, 500);
  expect(toBlob).toHaveBeenCalledWith(expect.any(Function), "image/png");
  expect(revoked).toHaveBeenCalledWith("blob:svg");
});

test("PNG reports a canvas that can't produce an image", async () => {
  stubCanvas(null);
  await expect(svgToPngBlob("<svg/>", 100, 100)).rejects.toThrow("Could not create the PNG");
});

test("downloadBlob clicks a link with the file name and frees the URL only after the download has started", () => {
  vi.useFakeTimers();
  const created = vi.fn(() => "blob:file");
  const revoked = vi.fn();
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked }));
  const clicked: { download: string; href: string }[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push({ download: this.download, href: this.href });
  });
  downloadBlob(new Blob(["x"]), "journey-2026-12-07.csv");
  expect(clicked).toEqual([{ download: "journey-2026-12-07.csv", href: "blob:file" }]);
  expect(document.querySelector("a[download]")).toBeNull();
  expect(revoked).not.toHaveBeenCalled();
  vi.runAllTimers();
  expect(revoked).toHaveBeenCalledWith("blob:file");
  vi.useRealTimers();
});
