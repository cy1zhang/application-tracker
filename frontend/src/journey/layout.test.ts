import { expect, test } from "vitest";

import { crowdedJourney, exampleJourney, fullLadderJourney, lopsidedJourney } from "../test/journeyFixtures";
import { SANKEY, layoutJourney, minRenderedWidth } from "./layout";
import { displayLabel, linkKey, selectionIds, toneOf } from "./model";

function byId<T extends { id: string }>(items: T[], id: string): T {
  const found = items.find((item) => item.id === id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
}

test("orders each column as the stage ladder first, then exits (waiting, no response, rejected, withdrawn)", () => {
  const layout = layoutJourney(exampleJourney());
  const column = (index: number) => layout.nodes.filter((node) => node.column === index).sort((a, b) => a.y - b.y).map((node) => node.id);
  expect(column(0)).toEqual(["applied"]);
  expect(column(1)).toEqual(["oa_received", "applied.waiting", "applied.no_response", "applied.rejected"]);
  expect(column(2)).toEqual(["interviewing"]);
  expect(column(3)).toEqual(["offer", "interviewing.rejected"]);
});

test("is deterministic whatever order the response lists nodes and links in", () => {
  const journey = exampleJourney();
  const shuffled = { ...journey, nodes: [...journey.nodes].reverse(), links: [...journey.links].reverse() };
  expect(layoutJourney(shuffled)).toEqual(layoutJourney(journey));
});

test("band widths are proportional to their values", () => {
  const journey = exampleJourney();
  journey.links[1] = { ...journey.links[1], value: 4, application_ids: ["a1", "b1", "c1", "d1"] };
  const layout = layoutJourney(journey);
  const four = layout.links.find((link) => link.target === "applied.no_response")!;
  const one = layout.links.find((link) => link.target === "applied.waiting")!;
  expect(four.width / one.width).toBeCloseTo(4);
});

test("tiny counts keep a minimum visible band width; the value stays exact", () => {
  const layout = layoutJourney(lopsidedJourney());
  const tiny = layout.links.find((link) => link.target === "interviewing")!;
  const big = layout.links.find((link) => link.target === "applied.no_response")!;
  expect(tiny.width).toBe(SANKEY.minBand);
  expect(tiny.value).toBe(1);
  expect(big.width).toBeGreaterThan(300);
  expect(byId(layout.nodes, "interviewing").height).toBeGreaterThanOrEqual(SANKEY.minBand);
});

test("bands stack without gaps or overlaps inside each node", () => {
  const layout = layoutJourney(exampleJourney());
  for (const node of layout.nodes) {
    const outgoing = layout.links.filter((link) => link.source === node.id).sort((a, b) => a.sourceY - b.sourceY);
    const incoming = layout.links.filter((link) => link.target === node.id).sort((a, b) => a.targetY - b.targetY);
    let y = node.y;
    for (const link of outgoing) { expect(link.sourceY).toBeCloseTo(y); y += link.width; }
    expect(y).toBeLessThanOrEqual(node.y + node.height + 0.01);
    y = node.y;
    for (const link of incoming) { expect(link.targetY).toBeCloseTo(y); y += link.width; }
    expect(y).toBeLessThanOrEqual(node.y + node.height + 0.01);
  }
});

test("nodes in a column never overlap and leave room for their one-line labels", () => {
  const layout = layoutJourney(exampleJourney());
  for (let column = 0; column <= 3; column += 1) {
    const nodes = layout.nodes.filter((node) => node.column === column).sort((a, b) => a.y - b.y);
    for (let index = 1; index < nodes.length; index += 1) {
      const above = nodes[index - 1];
      const aboveBottom = above.y + Math.max(above.height, SANKEY.labelSlot) - (SANKEY.labelSlot - Math.min(above.height, SANKEY.labelSlot)) / 2;
      expect(nodes[index].y).toBeGreaterThan(aboveBottom);
    }
  }
});

test("a band that skips a column runs in a lane above that column's nodes", () => {
  const layout = layoutJourney(exampleJourney());
  const skip = layout.links.find((link) => link.source === "applied" && link.target === "interviewing")!;
  expect(skip.sourceY).toBe(byId(layout.nodes, "applied").y);
  expect(byId(layout.nodes, "oa_received").y).toBeGreaterThanOrEqual(skip.sourceY + skip.width + SANKEY.gap);
});

test("columns step left to right and the drawing fits its viewBox", () => {
  const layout = layoutJourney(exampleJourney());
  const xs = [0, 1, 2, 3].map((column) => layout.nodes.find((node) => node.column === column)!.x);
  expect(xs).toEqual([...xs].sort((a, b) => a - b));
  expect(xs[0]).toBe(SANKEY.left);
  const last = layout.nodes.filter((node) => node.column === 3);
  expect(layout.width).toBeGreaterThanOrEqual(SANKEY.width);
  for (const node of last) expect(node.labelBox.x + node.labelBox.width).toBeLessThanOrEqual(layout.width);
  for (const node of layout.nodes) expect(node.y + node.height).toBeLessThanOrEqual(layout.height);
  for (const link of layout.links) expect(link.path).toMatch(/^M[\d. ]+(C[\d. ,]+)+L[\d. ]+(C[\d. ,]+)+Z$/);
});

test("labels: the root reads as all applications in scope, other nodes keep the server's label", () => {
  const journey = exampleJourney();
  expect(displayLabel(journey.nodes[0])).toBe("All applications");
  expect(displayLabel(journey.nodes[1])).toBe("Rejected, no interview");
  expect(layoutJourney(journey).nodes.find((node) => node.id === "applied")!.displayLabel).toBe("All applications");
});

test("band tones follow the target: stage colour forward, otherwise the outcome", () => {
  const nodes = new Map(exampleJourney().nodes.map((node) => [node.id, node]));
  expect(toneOf(nodes.get("oa_received")!)).toBe("oa_received");
  expect(toneOf(nodes.get("interviewing")!)).toBe("interviewing");
  expect(toneOf(nodes.get("offer")!)).toBe("offer");
  expect(toneOf(nodes.get("applied.rejected")!)).toBe("rejected");
  expect(toneOf(nodes.get("applied.no_response")!)).toBe("waiting");
  expect(toneOf(nodes.get("applied.waiting")!)).toBe("waiting");
  expect(toneOf({ ...nodes.get("applied.rejected")!, outcome: "withdrawn" })).toBe("withdrawn");
  expect(toneOf({ ...nodes.get("oa_received")!, id: "round_2", stage: "round_2" })).toBe("forward");
});

test("selection ids: a band is its ids, a node is the union of its inbound bands (the root: outbound)", () => {
  const journey = exampleJourney();
  expect(selectionIds(journey, { kind: "link", key: linkKey({ source: "interviewing", target: "offer" }) })).toEqual(["a5"]);
  expect(selectionIds(journey, { kind: "node", id: "interviewing" })).toEqual(["a4", "a5"]);
  expect(selectionIds(journey, { kind: "node", id: "applied" })).toEqual(["a1", "a2", "a3", "a4", "a5"]);
  expect(selectionIds(journey, { kind: "node", id: "gone" })).toBeNull();
  expect(selectionIds(journey, { kind: "link", key: "gone>x" })).toBeNull();
});

/** Points along every cubic segment of a ribbon path (M x y C ... L ... Z; absolute coordinates). */
function samplePath(path: string): Array<[number, number]> {
  const points: Array<[number, number]> = [];
  let current: [number, number] = [0, 0];
  for (const [, command, args] of path.matchAll(/([MLC])([^MLCZ]*)/g)) {
    const numbers = args.split(/[ ,]+/).filter(Boolean).map(Number);
    if (command === "C") {
      const [x1, y1, x2, y2, x3, y3] = numbers;
      for (let step = 0; step <= 40; step++) {
        const t = step / 40, u = 1 - t;
        points.push([
          u ** 3 * current[0] + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3,
          u ** 3 * current[1] + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3,
        ]);
      }
    }
    current = [numbers.at(-2)!, numbers.at(-1)!];
    if (command !== "C") points.push(current);
  }
  return points;
}

test("a band that skips a column never passes through a node it does not connect", () => {
  // 50 Applied -> OA -> Offer, and 1 Applied -> Interviewing: the thin band skips the tall OA node.
  const base = exampleJourney();
  const nodes = base.nodes.filter((item) => ["applied", "oa_received", "interviewing", "offer"].includes(item.id));
  const ids = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `${prefix}${index}`);
  const journey = {
    ...base, flow_total: 51, nodes,
    links: [
      { source: "applied", target: "oa_received", value: 50, application_ids: ids("o", 50) },
      { source: "oa_received", target: "offer", value: 50, application_ids: ids("o", 50) },
      { source: "applied", target: "interviewing", value: 1, application_ids: ["i0"] },
    ],
  };
  for (const variant of [journey, exampleJourney(), lopsidedJourney()]) {
    const layout = layoutJourney(variant);
    const column = new Map(layout.nodes.map((item) => [item.id, item.column]));
    for (const link of layout.links) {
      const points = samplePath(link.path);
      for (const other of layout.nodes) {
        const between = column.get(link.source)! < other.column && other.column < column.get(link.target)!;
        if (!between) continue;
        const inside = points.filter(([x, y]) => x >= other.x && x <= other.x + SANKEY.nodeWidth && y > other.y && y < other.y + other.height);
        expect(inside, `${link.key} crosses ${other.id}`).toEqual([]);
      }
    }
  }
});

// Label boxes are estimated from a fixed per-character width (SANKEY.charWidth), not measured; the browser check in
// the 6.5 report compares that estimate with rendered text.
type Box = { x: number; y: number; width: number; height: number };
const boxesOverlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
/** True when the ribbon's body covers any part of the box. Ribbons are functions of x, so its top edge decides. */
function bandCovers(link: { path: string; width: number }, box: Box): boolean {
  const topEdge = samplePath(link.path.slice(0, link.path.indexOf("L")));
  return topEdge.some(([x, y]) => x >= box.x && x <= box.x + box.width && y < box.y + box.height && y + link.width > box.y);
}

const labelFixtures: Array<[string, () => Parameters<typeof layoutJourney>[0]]> = [
  ["the example", exampleJourney], ["the lopsided journey", lopsidedJourney], ["every node at once", crowdedJourney],
  ["every round stage and offer outcome", fullLadderJourney],
];

test.each(labelFixtures)("labels never overlap each other, bands that are not theirs, or the edge of the drawing (%s)", (_name, make) => {
  const layout = layoutJourney(make());
  for (const node of layout.nodes) {
    const box = node.labelBox;
    expect(box.x, `${node.id} left`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${node.id} right`).toBeLessThanOrEqual(layout.width);
    expect(box.y, `${node.id} top`).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height, `${node.id} bottom`).toBeLessThanOrEqual(layout.height);
    for (const other of layout.nodes.filter((item) => item.id !== node.id)) {
      expect(boxesOverlap(box, other.labelBox), `${node.id} label overlaps ${other.id} label`).toBe(false);
      expect(boxesOverlap(box, { x: other.x, y: other.y, width: SANKEY.nodeWidth, height: other.height }), `${node.id} label covers node ${other.id}`).toBe(false);
    }
    for (const link of layout.links.filter((item) => item.source !== node.id && item.target !== node.id)) {
      expect(bandCovers(link, box), `${node.id} label is crossed by ${link.key}`).toBe(false);
    }
  }
});

test("a label sits beside its node (the root's to the left), centred on it", () => {
  const layout = layoutJourney(crowdedJourney());
  for (const node of layout.nodes) {
    const centre = node.y + node.height / 2;
    expect(node.labelBox.y + node.labelBox.height / 2).toBeCloseTo(centre);
    if (node.id === "applied") expect(node.labelBox.x + node.labelBox.width).toBeLessThanOrEqual(node.x);
    else expect(node.labelBox.x).toBeGreaterThanOrEqual(node.x + SANKEY.nodeWidth);
  }
});

test("the drawing widens to give long labels room instead of letting them run over the next column", () => {
  const layout = layoutJourney(crowdedJourney());
  const columns = [1, 2, 3].map((column) => layout.nodes.filter((node) => node.column === column));
  columns.forEach((nodes, index) => {
    const next = layout.nodes.find((node) => node.column === index + 2)!;
    for (const node of nodes) expect(node.labelBox.x + node.labelBox.width).toBeLessThan(next.x);
  });
});

test("a band leaving a labelled node runs level past the labels before it bends, whatever its target", () => {
  const layout = layoutJourney(crowdedJourney());
  const oa = layout.nodes.find((node) => node.id === "oa_received")!;
  for (const link of layout.links.filter((item) => item.source === "oa_received")) {
    const edge = samplePath(link.path.slice(0, link.path.indexOf("L")));
    const level = edge.filter(([x]) => x <= oa.labelBox.x + oa.labelBox.width);
    expect(new Set(level.map(([, y]) => Math.round(y * 10))).size, link.key).toBe(1);
  }
});

test("round stages sit between Interviewing and Offer; the owner's offer outcomes follow Offer in the offer colour", () => {
  const stage = (id: string, label: string, column: number, value: number, remaining = 0) => ({
    id, label, kind: "stage" as const, stage: id, outcome: null, column, value, remaining,
  });
  const outcome = (id: string, label: string, column: number, value: number, kind: "accepted" | "declined" | "rejected") => ({
    id, label, kind: "outcome" as const, stage: id.split(".")[0], outcome: kind, column, value, remaining: value,
  });
  const band = (source: string, target: string, ids: string[]) => ({ source, target, value: ids.length, application_ids: ids });
  const journey = exampleJourney({
    total: 3, flow_total: 3,
    nodes: [
      stage("applied", "Applied", 0, 3),
      stage("interviewing", "Interviewing", 2, 3),
      stage("round_2", "2nd round", 3, 3),
      outcome("round_2.rejected", "Rejected after 2nd round", 4, 1, "rejected"),
      stage("offer", "Offer", 5, 2),
      outcome("offer.declined", "Declined offer", 6, 1, "declined"),
      outcome("offer.accepted", "Accepted offer", 6, 1, "accepted"),
    ],
    links: [
      band("applied", "interviewing", ["r1", "r2", "r3"]),
      band("interviewing", "round_2", ["r1", "r2", "r3"]),
      band("round_2", "round_2.rejected", ["r3"]),
      band("round_2", "offer", ["r1", "r2"]),
      band("offer", "offer.accepted", ["r1"]),
      band("offer", "offer.declined", ["r2"]),
    ],
  });
  const layout = layoutJourney(journey);
  const column = (index: number) => layout.nodes.filter((node) => node.column === index).sort((a, b) => a.y - b.y).map((node) => node.id);
  expect(column(3)).toEqual(["round_2"]);
  expect(column(6)).toEqual(["offer.accepted", "offer.declined"]);
  const tones = Object.fromEntries(layout.links.map((link) => [link.key, link.tone]));
  expect(tones["interviewing>round_2"]).toBe("forward");
  expect(tones["offer>offer.accepted"]).toBe("offer");
  expect(tones["offer>offer.declined"]).toBe("offer");
});

// Task 7.3 (Codex layout P2, app-use p7): labels rendered at about 5px (390) and 6-7px (1440) once round stages and
// offer outcomes widened the layout to ~2,000 units. Rendered size = labelFont × rendered width / layout width.
test.each([
  ["example", exampleJourney], ["lopsided", lopsidedJourney], ["crowded", crowdedJourney], ["full ladder", fullLadderJourney],
])("the %s drawing never renders so narrow that labels drop below 11px or thin bands vanish", (_, journey) => {
  const layout = layoutJourney(journey());
  const scale = minRenderedWidth(layout) / layout.width;
  expect(SANKEY.labelFont * scale).toBeGreaterThanOrEqual(11);
  expect(SANKEY.minBand * scale).toBeGreaterThanOrEqual(2.5);
});

// Task 8.2 (app-use p8): the 11px floor made the full ladder 1,978 units (1,741px) inside a 932px box at 1440, so
// round, Offer and outcome columns needed a sideways scroll. The chart box at a 1440px desktop, with the Selection
// panel under the chart: 1440 - 2 (shell borders) - 72 (page padding) - 2 - 48 (chart card border and padding) =
// 1316px, or 1301px beside a classic 15px scrollbar; 1300 leaves no margin to lose.
const DESKTOP_CHART_BOX = 1300;

test.each([
  ["example", exampleJourney], ["lopsided", lopsidedJourney], ["crowded", crowdedJourney], ["full ladder (every stage, round and outcome)", fullLadderJourney],
])("at a 1440px desktop the whole %s chart fits its box with labels of 11px or more", (_, journey) => {
  const layout = layoutJourney(journey());
  expect(minRenderedWidth(layout)).toBeLessThanOrEqual(DESKTOP_CHART_BOX);
  // Rendered at the box width (it never renders narrower than minRenderedWidth), labels are at least 11px.
  const rendered = Math.max(minRenderedWidth(layout), Math.min(DESKTOP_CHART_BOX, layout.width));
  expect((SANKEY.labelFont * rendered) / layout.width).toBeGreaterThanOrEqual(11);
});

test("phones still scroll: even the least drawing is wider than a 390px screen's chart box", () => {
  expect(minRenderedWidth({ width: SANKEY.width })).toBeGreaterThan(390);
  expect(minRenderedWidth(layoutJourney(fullLadderJourney()))).toBeGreaterThan(860);
});

test("a long label wraps onto two lines at a space, the count ending the last; its box and slot grow to fit", () => {
  const layout = layoutJourney(fullLadderJourney());
  const withdrew = byId(layout.nodes, "round_3.withdrawn");
  expect(withdrew.displayLabel).toBe("Withdrew after 3rd+ round");
  expect(withdrew.labelLines).toEqual(["Withdrew after", "3rd+ round"]);
  expect(withdrew.labelBox.height).toBe(SANKEY.labelHeight + SANKEY.lineHeight);
  // The widest line sets the width: "Withdrew after" (14 characters) beats "3rd+ round" + its count.
  expect(withdrew.labelBox.width).toBe(14 * SANKEY.charWidth);
  expect(byId(layout.nodes, "offer").labelLines).toEqual(["Offer"]);
  expect(byId(layout.nodes, "offer").labelBox.height).toBe(SANKEY.labelHeight);
  // No label is wider than the wrap width once wrapped (the longest words still fit on a line).
  for (const node of layout.nodes.filter((item) => item.id !== "applied")) expect(node.labelBox.width, node.id).toBeLessThanOrEqual(SANKEY.wrapWidth);
});

test("an offer without an outcome yet leaves Offer as an Offer open band, so Offer's outflows add up (Task 7.3)", () => {
  const layout = layoutJourney(fullLadderJourney());
  const offer = byId(layout.nodes, "offer");
  const open = byId(layout.nodes, "offer.waiting");
  expect(open.displayLabel).toBe("Offer open");
  expect(open.column).toBe(offer.column + 1);
  const outflow = layout.links.filter((link) => link.source === "offer");
  expect(outflow.reduce((total, link) => total + link.value, 0)).toBe(offer.value);
  expect(outflow.find((link) => link.target === "offer.waiting")!.tone).toBe("waiting");
});
