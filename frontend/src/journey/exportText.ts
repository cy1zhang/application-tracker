import type { Application, ApplicationStatus, Journey } from "../api/types";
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
 * Every status change of every application in the journey's scope, drawn or not shown: the rows of the CSV's second
 * section. (The server's `status_event_count` covers only the drawn applications, so it is not used for display.)
 */
export function statusChangeCount(journey: Journey): number {
  return journey.status_history.reduce((total, { changes }) => total + changes.length, 0);
}

/** The title and subtitle written above an exported picture: what it shows, for which filters, and both dates. */
export function exportHeading(journey: Journey, filters: JourneyFilters, scope: string, exportedAt: Date): { title: string; subtitle: string } {
  const drawn = journey.flow_total;
  return {
    title: `Where ${drawn} application${drawn === 1 ? "" : "s"} went`,
    subtitle: [
      scope, ...(filters.roleType ? [ROLE_TYPE_LABELS[filters.roleType]] : []), `No response after ${filters.noResponseDays} days`,
      `Data as of ${localIsoDate(new Date(journey.as_of))}`, `Exported ${localIsoDate(exportedAt)}`,
    ].join(" · "),
  };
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
    `// Generated: ${generated} (data as of ${localIsoDate(new Date(journey.as_of))})`,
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

export const STATUS_CHANGE_COLUMNS = ["application_id", "company", "changed_at", "from_status", "to_status", "origin"] as const;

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
 * Two tables in one file, separated by a blank line: a row per application in the journey's scope (those drawn,
 * with their path through the chart, and those not shown, with the bucket that holds them), then a row per status
 * change (oldest first per application) with `changed_at` as the recorded UTC ISO timestamp and the origin
 * (user, rules or ai) as recorded. Nothing is inferred: unknown values read "Unknown". Applications the journey
 * names but `applications` lacks still get rows, with unknown fields.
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
  const statusLabel = (status: ApplicationStatus | null) => (status ? STATUS_LABELS[status] : UNKNOWN);
  const changeLines = journey.status_history.flatMap(({ application_id, changes }) =>
    changes.map((change) => [
      application_id, byId.get(application_id)?.company ?? UNKNOWN, change.at, statusLabel(change.from), statusLabel(change.to), change.origin,
    ]),
  );
  const table = (header: readonly string[], body: string[][]) => [[...header], ...body].map((line) => line.map(csvCell).join(",")).join("\r\n") + "\r\n";
  return `${table(CSV_COLUMNS, lines)}\r\n${table(STATUS_CHANGE_COLUMNS, changeLines)}`;
}
