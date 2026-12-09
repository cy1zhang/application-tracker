import { createElement } from "react";

import { JourneySankey } from "./JourneySankey";
import { SANKEY, type SankeyLayout } from "./layout";

const SVG_NS = "http://www.w3.org/2000/svg";
const PNG_SCALE = 2;

// What the journey CSS sets on the drawing; an exported file has no stylesheet, so each is written onto the element.
const PAINTED_PROPERTIES = [
  "fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-linejoin", "paint-order",
  "font-family", "font-size", "font-weight", "font-variant-numeric", "text-anchor",
];

/**
 * The journey as a self-contained SVG file: the plain chart (nothing selected), with every fill, stroke and font
 * from the page's computed styles written inline, a surface-coloured background, and the title and description.
 * With a `heading`, a visible title and subtitle (SANKEY.exportHeader units tall) sit above the chart.
 */
export async function buildStandaloneSvg({ layout, title, description, heading }: {
  layout: SankeyLayout; title: string; description: string; heading?: { title: string; subtitle: string };
}): Promise<string> {
  // Loaded on demand: only exporting needs the server renderer.
  const { renderToStaticMarkup } = await import("react-dom/server");
  const host = document.createElement("div");
  // The chart card's class, so the computed colours are the ones the page shows; kept out of sight and layout.
  host.className = "journey-chart";
  host.style.cssText = `position:absolute;left:-10000px;top:0;width:${layout.width}px;visibility:hidden`;
  host.innerHTML = renderToStaticMarkup(createElement(JourneySankey, { layout, title, description, selection: null, onSelect: () => undefined }));
  document.body.append(host);
  try {
    const svg = host.querySelector("svg")!;
    const background = getComputedStyle(host).backgroundColor;
    for (const element of svg.querySelectorAll("path, rect, text, tspan")) inlinePaint(element);
    inlinePaint(svg, ["font-family"]);
    for (const element of [svg, ...svg.querySelectorAll("*")]) {
      for (const { name } of [...element.attributes]) {
        if (name === "class" || name === "tabindex" || name === "aria-pressed" || name.startsWith("data-")) element.removeAttribute(name);
        if (element !== svg && (name === "role" || name === "aria-label")) element.removeAttribute(name);
      }
    }
    svg.setAttribute("role", "img");
    const top = heading ? SANKEY.exportHeader : 0;
    const height = layout.height + top;
    svg.setAttribute("width", String(layout.width));
    svg.setAttribute("height", String(height));
    svg.setAttribute("viewBox", `0 0 ${layout.width} ${height}`);
    const surface = document.createElementNS(SVG_NS, "rect");
    surface.setAttribute("width", String(layout.width));
    surface.setAttribute("height", String(height));
    surface.setAttribute("fill", background && background !== "rgba(0, 0, 0, 0)" ? background : "#ffffff");
    svg.querySelector("desc")!.after(surface);
    if (heading) {
      const ink = getComputedStyle(host).color || "#111111";
      const chart = document.createElementNS(SVG_NS, "g");
      chart.setAttribute("transform", `translate(0 ${top})`);
      for (const child of [...svg.children].filter((child) => child !== surface && child.localName !== "title" && child.localName !== "desc")) chart.append(child);
      const line = (text: string, y: number, size: number, weight: number, opacity: number) => {
        const element = document.createElementNS(SVG_NS, "text");
        element.setAttribute("x", "16");
        element.setAttribute("y", String(y));
        element.setAttribute("style", `fill: ${ink}; fill-opacity: ${opacity}; font-size: ${size}px; font-weight: ${weight};`);
        element.textContent = text;
        return element;
      };
      surface.after(line(heading.title, 28, 20, 600, 1), line(heading.subtitle, 50, 12.5, 400, 0.75), chart);
    }
    return new XMLSerializer().serializeToString(svg);
  } finally {
    host.remove();
  }
}

function inlinePaint(element: Element, properties: string[] = PAINTED_PROPERTIES) {
  const computed = getComputedStyle(element);
  const declarations = properties.flatMap((property) => {
    const value = computed.getPropertyValue(property);
    return value === "" ? [] : [`${property}: ${value}`];
  });
  if (declarations.length > 0) element.setAttribute("style", `${declarations.join("; ")};`);
}

/** Draws an SVG file onto a canvas at 2x and returns it as a PNG. */
export async function svgToPngBlob(svgText: string, width: number, height: number): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml" }));
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const loading = new Image();
      loading.onload = () => resolve(loading);
      loading.onerror = () => reject(new Error("Could not draw the chart"));
      loading.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = width * PNG_SCALE;
    canvas.height = height * PNG_SCALE;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("Could not create the PNG");
    context.scale(PNG_SCALE, PNG_SCALE);
    context.drawImage(image, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (blob === null) throw new Error("Could not create the PNG");
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  // After click() the browser may still be reading the blob; free it once the download has started.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
