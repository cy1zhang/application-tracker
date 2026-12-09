import { useState } from "react";

import type { Application, Journey } from "../api/types";
import { buildStandaloneSvg, downloadBlob, svgToPngBlob } from "./exportImage";
import { describeFilters, exportHeading, journeyCsv, localIsoDate, sankeymaticText } from "./exportText";
import type { JourneyFilters } from "./filters";
import { SANKEY, type SankeyLayout } from "./layout";
import { applicationCount } from "./JourneySankey";

type Props = {
  journey: Journey;
  /** Null when nothing could be drawn: only the CSV, which needs no chart, is offered. */
  layout: SankeyLayout | null;
  filters: JourneyFilters;
  /** The cycle label the page shows ("All cycles", "Summer 2027"). */
  scope: string;
  /** The chart's SVG <title> and <desc>, kept in the exported SVG. */
  title: string;
  description: string;
  applications: Application[];
};

/** Copy the chart as SankeyMATIC text, or download it as SVG, PNG or CSV. Every result is announced. */
export function ExportPanel({ journey, layout, filters, scope, title, description, applications }: Props) {
  const [message, setMessage] = useState("");
  const [fallbackText, setFallbackText] = useState<string | null>(null);
  const filename = (extension: string) => `journey-${localIsoDate(new Date())}.${extension}`;
  const inChart = `${applicationCount(journey.flow_total)} in chart`;

  async function copy() {
    if (layout === null) return;
    const text = sankeymaticText(journey, { filters: describeFilters(filters, scope), generated: localIsoDate(new Date()) });
    try {
      await navigator.clipboard.writeText(text);
      setFallbackText(null);
      setMessage(`Copied SankeyMATIC text (${layout.links.length} flows, ${inChart}).`);
    } catch {
      // No clipboard permission or API: show the text selected, so Ctrl+C or Cmd+C finishes the job.
      setFallbackText(text);
      setMessage("Could not use the clipboard. The text is selected below: press Ctrl+C or Cmd+C to copy it.");
    }
  }

  async function downloadImage(kind: "svg" | "png") {
    if (layout === null) return;
    try {
      const heading = exportHeading(journey, filters, scope, new Date());
      const svg = await buildStandaloneSvg({ layout, title, description, heading });
      const blob = kind === "svg" ? new Blob([svg], { type: "image/svg+xml" }) : await svgToPngBlob(svg, layout.width, layout.height + SANKEY.exportHeader);
      const name = filename(kind);
      downloadBlob(blob, name);
      setMessage(`Downloaded ${name}: ${inChart}.`);
    } catch (caught) {
      setMessage(`Could not download the ${kind.toUpperCase()}: ${caught instanceof Error ? caught.message : "unknown error"}.`);
    }
  }

  function downloadCsv() {
    const name = filename("csv");
    // The byte-order mark makes Excel read the file as UTF-8.
    downloadBlob(new Blob(["\ufeff", journeyCsv(journey, applications)], { type: "text/csv;charset=utf-8" }), name);
    // The file lists every application in scope; the chart draws only those with a known status and cycle, role type and date.
    setMessage(`Downloaded ${name}: ${applicationCount(journey.total)}${journey.total === journey.flow_total ? "" : ` (${journey.flow_total} in chart)`}.`);
  }

  return (
    <section className="journey-export" aria-labelledby="journey-export-title">
      <h3 id="journey-export-title">Export</h3>
      <div className="journey-export-actions">
        {layout !== null && (
          <>
            <button type="button" onClick={copy}>Copy SankeyMATIC text</button>
            <button type="button" onClick={() => downloadImage("svg")}>Download SVG</button>
            <button type="button" onClick={() => downloadImage("png")}>Download PNG</button>
          </>
        )}
        <button type="button" onClick={downloadCsv}>Download CSV</button>
      </div>
      <p role="status" className="journey-muted">{message}</p>
      {fallbackText !== null && (
        <div className="field">
          <label htmlFor="journey-export-text">SankeyMATIC text</label>
          <textarea id="journey-export-text" readOnly rows={8} value={fallbackText} onFocus={(event) => event.currentTarget.select()} autoFocus />
        </div>
      )}
    </section>
  );
}
