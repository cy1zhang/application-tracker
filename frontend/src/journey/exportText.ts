import type { Application, Journey } from "../api/types";
import { ROLE_TYPE_LABELS, STATUS_LABELS, UNKNOWN, formatCycle } from "../applications/labels";
import type { JourneyFilters } from "./filters";
import { layoutJourney } from "./layout";
import { ROOT_ID, displayLabel } from "./model";

/** The local calendar day as YYYY-MM-DD (the date in export file names and headers). */
export function localIsoDate(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The filters in one line, for export headers. `scope` is the cycle label the page shows. */
export function describeFilters(filters: JourneyFilters, scope: string): string {
  const role = filters.roleType === null ? "all" : ROLE_TYPE_LABELS[filters.roleType];
  return [
    `Cycle: ${scope}`, `Role type: ${role}`, `Applied from: ${filters.from ?? "any"}`, `Applied to: ${filters.to ?? "any"}`,
    `No response after: ${filters.noResponseDays} days`,
  ].join("; ");
}

/**
 * SankeyMATIC input: one `Source [N] Target` line per flow, with the labels the chart shows (the root is "All
 * applications"). Applications that can't be placed are `//` comments, never flows. Links come in the chart's order.
 */
export function sankeymaticText(journey: Journey, { filters, generated }: { filters: string; generated: string }): string {
  const nodes = new Map(journey.nodes.map((node) => [node.id, displayLabel(node)]));
  const header = [
    "// Journey from Application Tracker",
    `// Filters: ${filters}`,
    `// Generated: ${generated} (data as of ${journey.as_of.slice(0, 10)})`,
    "// All applications is every application in these filters with a known status.",
    ...journey.excluded.filter((bucket) => bucket.count > 0).map((bucket) => `// Not shown: ${bucket.count} ${bucket.label.toLowerCase()}`),
  ];
  const flows = layoutJourney(journey).links.map((link) => `${nodes.get(link.source)} [${link.value}] ${nodes.get(link.target)}`);
  return `${[...header, "", ...flows].join("\n")}\n`;
}

/**
 * One CSV cell. RFC 4180 quoting (comma, quote, CR or LF), and a cell that a spreadsheet would read as a formula
 * (starts with =, +, -, @, tab or CR) gets a leading single quote.
 */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export const CSV_COLUMNS = [
  "application_id", "company", "role", "role_type", "cycle", "application_date", "current_status",
  "journey_path", "journey_end", "not_shown_reason",
] as const;

/** Each application's chain of node labels, root first, from the links that carry its id. */
function journeyPaths(journey: Journey): Map<string, string[]> {
  const labels = new Map(journey.nodes.map((node) => [node.id, displayLabel(node)]));
  const next = new Map<string, Map<string, string>>();
  for (const link of journey.links) {
    for (const id of link.application_ids) next.set(id, (next.get(id) ?? new Map()).set(link.source, link.target));
  }
  const paths = new Map<string, string[]>();
  for (const [id, steps] of next) {
    const path = [labels.get(ROOT_ID)!];
    for (let node = steps.get(ROOT_ID); node !== undefined && path.length <= journey.nodes.length; node = steps.get(node)) {
      path.push(labels.get(node) ?? node);
    }
    paths.set(id, path);
  }
  return paths;
}

/**
 * Rows for the applications in the journey's scope: those drawn (with their path through the chart) and those
 * not shown (with the bucket that holds them). Nothing is inferred: unknown values read "Unknown". Applications
 * the journey names but `applications` lacks still get a row, with unknown fields. The journey response carries
 * paths, not dates, so per-change dates are not included.
 */
export function journeyCsv(journey: Journey, applications: Application[]): string {
  const byId = new Map(applications.map((application) => [application.application_id, application]));
  const paths = journeyPaths(journey);
  const rows: { id: string; reason: string }[] = [
    ...[...paths.keys()].sort().map((id) => ({ id, reason: "" })),
    ...journey.excluded.flatMap((bucket) => bucket.application_ids.map((id) => ({ id, reason: bucket.label }))),
  ];
  const lines = rows.map(({ id, reason }) => {
    const application = byId.get(id);
    const path = paths.get(id) ?? [];
    return [
      id,
      application?.company ?? UNKNOWN,
      application?.role ?? UNKNOWN,
      application?.role_type ? ROLE_TYPE_LABELS[application.role_type] : UNKNOWN,
      application ? formatCycle(application.season, application.year) : UNKNOWN,
      application?.application_date ?? UNKNOWN,
      application?.status ? STATUS_LABELS[application.status] : UNKNOWN,
      path.join(" → "),
      path.at(-1) ?? "",
      reason,
    ];
  });
  return [[...CSV_COLUMNS], ...lines].map((line) => line.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
