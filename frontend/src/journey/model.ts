import type { Journey, JourneyLink, JourneyNode, JourneyOutcome } from "../api/types";

/** The root node's id: it stands for every application in scope with a known status, not an inferred status. */
export const ROOT_ID = "applied";

/** On screen the root is "All applications"; every other node keeps the server's (unique) label. */
export function displayLabel(node: Pick<JourneyNode, "id" | "label">): string {
  return node.id === ROOT_ID ? "All applications" : node.label;
}

/** Band colour family, from the band's target: forward moves take the stage's status colour. */
export type Tone = "oa_received" | "interviewing" | "offer" | "forward" | "rejected" | "withdrawn" | "waiting";

const STAGE_TONES: readonly string[] = ["oa_received", "interviewing", "offer"];
const OUTCOME_TONES: Record<JourneyOutcome, Tone> = {
  rejected: "rejected",
  withdrawn: "withdrawn",
  no_response: "waiting",
  waiting: "waiting",
  // The owner's offer outcomes continue the offer band; their labels tell them apart.
  accepted: "offer",
  declined: "offer",
};

export function toneOf(target: JourneyNode): Tone {
  if (target.outcome !== null) return OUTCOME_TONES[target.outcome];
  return STAGE_TONES.includes(target.id) ? (target.id as Tone) : "forward";
}

/** Exit order inside a column, below the stage node. */
export const OUTCOME_ORDER: readonly JourneyOutcome[] = ["waiting", "no_response", "accepted", "declined", "rejected", "withdrawn"];

export function linkKey(link: Pick<JourneyLink, "source" | "target">): string {
  return `${link.source}>${link.target}`;
}

export type Selection = { kind: "link"; key: string } | { kind: "node"; id: string };

/**
 * The applications a selection stands for: a band's ids; a node's inbound bands (the root's outbound bands).
 * null when the selection no longer exists in this journey (e.g. after a filter change).
 */
export function selectionIds(journey: Journey, selection: Selection): string[] | null {
  if (selection.kind === "link") return journey.links.find((link) => linkKey(link) === selection.key)?.application_ids ?? null;
  if (!journey.nodes.some((node) => node.id === selection.id)) return null;
  const links = journey.links.filter((link) => (selection.id === ROOT_ID ? link.source : link.target) === selection.id);
  return [...new Set(links.flatMap((link) => link.application_ids))].sort();
}
