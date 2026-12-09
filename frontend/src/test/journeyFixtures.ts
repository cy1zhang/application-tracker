import type { Journey, JourneyLink, JourneyNode } from "../api/types";

function node(id: string, label: string, column: number, value: number, remaining: number): JourneyNode {
  const [stage, outcome] = id.split(".");
  return {
    id, label, kind: outcome ? "outcome" : "stage", stage,
    outcome: (outcome ?? null) as JourneyNode["outcome"], column, value, remaining,
  };
}

function link(source: string, target: string, ids: string[]): JourneyLink {
  return { source, target, value: ids.length, application_ids: ids };
}

const ids = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`);

/** The 6.1 report's example (synthetic ids): 5 in the flow, 1 unknown cycle, 1 unknown status. */
export function exampleJourney(overrides: Partial<Journey> = {}): Journey {
  return {
    as_of: "2026-12-01T00:00:00Z", no_response_days: 30,
    total: 7, flow_total: 5, status_event_count: 10,
    nodes: [
      node("applied", "Applied", 0, 5, 0),
      node("applied.rejected", "Rejected, no interview", 1, 1, 1),
      node("applied.no_response", "No response", 1, 1, 1),
      node("applied.waiting", "Still waiting", 1, 1, 1),
      node("oa_received", "OA received", 1, 1, 0),
      node("interviewing", "Interviewing", 2, 2, 0),
      node("interviewing.rejected", "Rejected after interview", 3, 1, 1),
      node("offer", "Offer", 3, 1, 1),
    ],
    links: [
      link("applied", "applied.rejected", ["a3"]),
      link("applied", "applied.no_response", ["a1"]),
      link("applied", "applied.waiting", ["a2"]),
      link("applied", "oa_received", ["a4"]),
      link("applied", "interviewing", ["a5"]),
      link("oa_received", "interviewing", ["a4"]),
      link("interviewing", "interviewing.rejected", ["a4"]),
      link("interviewing", "offer", ["a5"]),
    ],
    excluded: [
      { key: "unknown_cycle", label: "Unknown cycle", count: 1, application_ids: ["a7"] },
      { key: "unknown_role_type", label: "Unknown role type", count: 0, application_ids: [] },
      { key: "unknown_date", label: "Unknown application date", count: 0, application_ids: [] },
      { key: "unknown_status", label: "Unknown status", count: 1, application_ids: ["a6"] },
    ],
    status_history: [
      { application_id: "a1", changes: [{ at: "2026-09-20T10:00:00Z", from: null, to: "applied", origin: "user" }] },
      {
        application_id: "a4",
        changes: [
          { at: "2026-09-02T09:30:00Z", from: null, to: "applied", origin: "user" },
          { at: "2026-09-20T14:05:00Z", from: "applied", to: "oa_received", origin: "rules" },
          { at: "2026-10-03T08:00:00Z", from: "oa_received", to: "interviewing", origin: "ai" },
          { at: "2026-11-01T16:45:00Z", from: "interviewing", to: "rejected", origin: "user" },
        ],
      },
      {
        application_id: "a6",
        changes: [
          { at: "2026-09-05T12:00:00Z", from: null, to: "applied", origin: "user" },
          { at: "2026-09-06T12:00:00Z", from: "applied", to: null, origin: "user" },
        ],
      },
    ],
    ...overrides,
  };
}

/** A lopsided journey: 1,000 applications, one of which reached an interview. */
export function lopsidedJourney(): Journey {
  return {
    as_of: "2026-12-01T00:00:00Z", no_response_days: 30,
    total: 1000, flow_total: 1000, status_event_count: 1001,
    nodes: [
      node("applied", "Applied", 0, 1000, 0),
      node("applied.no_response", "No response", 1, 999, 999),
      node("interviewing", "Interviewing", 2, 1, 0),
      node("interviewing.waiting", "Still interviewing", 3, 1, 1),
    ],
    links: [
      link("applied", "applied.no_response", ids("n", 999)),
      link("applied", "interviewing", ["i1"]),
      link("interviewing", "interviewing.waiting", ["i1"]),
    ],
    excluded: [
      { key: "unknown_cycle", label: "Unknown cycle", count: 0, application_ids: [] },
      { key: "unknown_role_type", label: "Unknown role type", count: 0, application_ids: [] },
      { key: "unknown_date", label: "Unknown application date", count: 0, application_ids: [] },
      { key: "unknown_status", label: "Unknown status", count: 0, application_ids: [] },
    ],
    status_history: [],
  };
}
