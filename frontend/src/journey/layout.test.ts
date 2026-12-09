import { expect, test } from "vitest";

import { exampleJourney, lopsidedJourney } from "../test/journeyFixtures";
import { SANKEY, layoutJourney } from "./layout";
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
  expect(xs[3] + SANKEY.nodeWidth).toBe(SANKEY.width - SANKEY.right);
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
