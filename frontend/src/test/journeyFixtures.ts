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

/**
 * Every node of the ladder at once, with exits from every stage and bands that skip one and two columns: the
 * crowded case for label placement. 394 applications; counts vary from 1 to 264.
 */
export function crowdedJourney(): Journey {
  const specs: Array<[string, string, number, number, number]> = [
    // id, label, column, value, remaining
    ["applied", "Applied", 0, 394, 0],
    ["oa_received", "OA received", 1, 24, 0],
    ["applied.rejected", "Rejected, no interview", 1, 71, 71],
    ["applied.withdrawn", "Withdrew early", 1, 4, 4],
    ["applied.no_response", "No response", 1, 264, 264],
    ["applied.waiting", "Still waiting", 1, 10, 10],
    ["interviewing", "Interviewing", 2, 31, 0],
    ["oa_received.rejected", "Rejected after OA", 2, 5, 5],
    ["oa_received.withdrawn", "Withdrew after OA", 2, 1, 1],
    ["oa_received.waiting", "Awaiting OA result", 2, 6, 6],
    ["offer", "Offer", 3, 9, 7],
    ["interviewing.rejected", "Rejected after interview", 3, 10, 10],
    ["interviewing.withdrawn", "Withdrew after interview", 3, 2, 2],
    ["interviewing.waiting", "Still interviewing", 3, 12, 12],
    ["offer.rejected", "Rejected after offer", 4, 1, 1],
    ["offer.withdrawn", "Withdrew after offer", 4, 1, 1],
  ];
  const nodes = specs.map(([id, label, column, value, remaining]) => ({ ...node(id, label, column, value, remaining) }));
  const flows: Array<[string, string, number]> = [
    ["applied", "oa_received", 24], ["applied", "applied.rejected", 71], ["applied", "applied.withdrawn", 4],
    ["applied", "applied.no_response", 264], ["applied", "applied.waiting", 10],
    ["applied", "interviewing", 20], ["applied", "offer", 1],
    ["oa_received", "oa_received.rejected", 5], ["oa_received", "oa_received.withdrawn", 1],
    ["oa_received", "oa_received.waiting", 6], ["oa_received", "interviewing", 11], ["oa_received", "offer", 1],
    ["interviewing", "interviewing.rejected", 10], ["interviewing", "interviewing.withdrawn", 2],
    ["interviewing", "interviewing.waiting", 12], ["interviewing", "offer", 7],
    ["offer", "offer.rejected", 1], ["offer", "offer.withdrawn", 1],
  ];
  return {
    as_of: "2026-12-01T00:00:00Z", no_response_days: 30, total: 394, flow_total: 394, status_event_count: 540,
    nodes,
    links: flows.map(([source, target, value]) => link(source, target, ids(`${source}-${target}-`, value))),
    excluded: [
      { key: "unknown_cycle", label: "Unknown cycle", count: 0, application_ids: [] },
      { key: "unknown_role_type", label: "Unknown role type", count: 0, application_ids: [] },
      { key: "unknown_date", label: "Unknown application date", count: 0, application_ids: [] },
      { key: "unknown_status", label: "Unknown status", count: 0, application_ids: [] },
    ],
    status_history: [],
  };
}

/**
 * The whole ladder with round stages and the owner's offer outcomes (columns 0-6, every node label the backend
 * can send): the widest layout, about 2,000 units. 400 applications.
 */
export function fullLadderJourney(): Journey {
  const specs: Array<[string, string, number, number, number]> = [
    ["applied", "Applied", 0, 400, 0],
    ["oa_received", "OA received", 1, 30, 0],
    ["applied.rejected", "Rejected, no interview", 1, 70, 70],
    ["applied.withdrawn", "Withdrew early", 1, 4, 4],
    ["applied.no_response", "No response", 1, 260, 260],
    ["applied.waiting", "Still waiting", 1, 10, 10],
    ["interviewing", "Interviewing", 2, 36, 0],
    ["oa_received.rejected", "Rejected after OA", 2, 6, 6],
    ["oa_received.withdrawn", "Withdrew after OA", 2, 1, 1],
    ["oa_received.waiting", "Awaiting OA result", 2, 7, 7],
    ["round_2", "2nd round", 3, 20, 0],
    ["interviewing.rejected", "Rejected after interview", 3, 8, 8],
    ["interviewing.withdrawn", "Withdrew after interview", 3, 2, 2],
    ["interviewing.waiting", "Still interviewing", 3, 6, 6],
    ["round_3", "3rd round+", 4, 10, 0],
    ["round_2.rejected", "Rejected after 2nd round", 4, 4, 4],
    ["round_2.withdrawn", "Withdrew after 2nd round", 4, 1, 1],
    ["round_2.waiting", "Still in 2nd round", 4, 3, 3],
    ["offer", "Offer", 5, 14, 0],
    ["round_3.rejected", "Rejected after 3rd+ round", 5, 2, 2],
    ["round_3.withdrawn", "Withdrew after 3rd+ round", 5, 1, 1],
    ["round_3.waiting", "Still in 3rd+ round", 5, 1, 1],
    ["offer.accepted", "Accepted offer", 6, 3, 3],
    ["offer.declined", "Declined offer", 6, 2, 2],
    ["offer.rejected", "Rejected after offer", 6, 1, 1],
    ["offer.withdrawn", "Withdrew after offer", 6, 1, 1],
    ["offer.waiting", "Offer open", 6, 7, 7],
  ];
  const nodes = specs.map(([id, label, column, value, remaining]) => ({ ...node(id, label, column, value, remaining) }));
  const flows: Array<[string, string, number]> = [
    ["applied", "oa_received", 30], ["applied", "applied.rejected", 70], ["applied", "applied.withdrawn", 4],
    ["applied", "applied.no_response", 260], ["applied", "applied.waiting", 10], ["applied", "interviewing", 22],
    ["applied", "offer", 1], ["applied", "round_2", 3],
    ["oa_received", "oa_received.rejected", 6], ["oa_received", "oa_received.withdrawn", 1],
    ["oa_received", "oa_received.waiting", 7], ["oa_received", "interviewing", 14], ["oa_received", "round_2", 2],
    ["interviewing", "interviewing.rejected", 8], ["interviewing", "interviewing.withdrawn", 2],
    ["interviewing", "interviewing.waiting", 6], ["interviewing", "round_2", 15], ["interviewing", "offer", 5],
    ["round_2", "round_2.rejected", 4], ["round_2", "round_2.withdrawn", 1], ["round_2", "round_2.waiting", 3],
    ["round_2", "round_3", 10], ["round_2", "offer", 2],
    ["round_3", "round_3.rejected", 2], ["round_3", "round_3.withdrawn", 1], ["round_3", "round_3.waiting", 1],
    ["round_3", "offer", 6],
    ["offer", "offer.accepted", 3], ["offer", "offer.declined", 2], ["offer", "offer.rejected", 1],
    ["offer", "offer.withdrawn", 1], ["offer", "offer.waiting", 7],
  ];
  return {
    as_of: "2026-12-01T00:00:00Z", no_response_days: 30, total: 400, flow_total: 400, status_event_count: 600,
    nodes,
    links: flows.map(([source, target, value]) => link(source, target, ids(`${source}-${target}-`, value))),
    excluded: [
      { key: "unknown_cycle", label: "Unknown cycle", count: 0, application_ids: [] },
      { key: "unknown_role_type", label: "Unknown role type", count: 0, application_ids: [] },
      { key: "unknown_date", label: "Unknown application date", count: 0, application_ids: [] },
      { key: "unknown_status", label: "Unknown status", count: 0, application_ids: [] },
    ],
    status_history: [],
  };
}
