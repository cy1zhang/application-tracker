import type { Journey, JourneyLink, JourneyNode } from "../api/types";
import { OUTCOME_ORDER, displayLabel, linkKey, toneOf, type Tone } from "./model";

/** Geometry in viewBox units. The drawing scales to its container; the height grows with the data. */
export const SANKEY = {
  width: 1120,
  /** Room left of the root node for its label and count. */
  left: 150,
  /** Room right of the last column for its labels. */
  right: 210,
  top: 16,
  bottom: 16,
  nodeWidth: 10,
  /** Vertical gap between nodes in a column (and below a lane of column-skipping bands). */
  gap: 12,
  /** Every node gets at least this much height so its one-line label never collides with the next. */
  labelSlot: 18,
  /** Thinnest band drawn, so a count of 1 stays visible next to a count of 1,000. */
  minBand: 3,
  /** Largest height per application, so a handful of rows doesn't draw huge blocks. */
  maxPerApplication: 24,
  /** Height the whole flow (flow_total) is scaled to, before minimum widths and label slots. */
  flowHeight: 420,
} as const;

export type PlacedNode = JourneyNode & { displayLabel: string; x: number; y: number; height: number };
export type PlacedLink = JourneyLink & {
  key: string;
  tone: Tone;
  width: number;
  /** Top of the band where it leaves its source and enters its target. */
  sourceY: number;
  targetY: number;
  /** A closed ribbon (SVG path data) from the source's right edge to the target's left edge. */
  path: string;
};
export type SankeyLayout = { width: number; height: number; nodes: PlacedNode[]; links: PlacedLink[] };

const round = (value: number) => Math.round(value * 10) / 10;

function nodeOrder(a: JourneyNode, b: JourneyNode): number {
  const rank = (node: JourneyNode) => (node.outcome === null ? -1 : OUTCOME_ORDER.indexOf(node.outcome));
  return a.column - b.column || rank(a) - rank(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * A closed ribbon through `points` (top edge of the band, left to right), each joined to the next by an S-curve with
 * horizontal tangents. Two points make a plain ribbon; a band that skips columns also passes a point in each.
 */
function ribbon(points: Array<readonly [number, number]>, width: number): string {
  const curve = ([xa, ya]: readonly [number, number], [xb, yb]: readonly [number, number], offset: number) => {
    const xm = round((xa + xb) / 2);
    return `C${xm} ${round(ya + offset)},${xm} ${round(yb + offset)},${xb} ${round(yb + offset)}`;
  };
  const last = points[points.length - 1];
  const forward = points.slice(1).map((point, index) => curve(points[index], point, 0)).join("");
  const reversed = [...points].reverse();
  const back = reversed.slice(1).map((point, index) => curve(reversed[index], point, width)).join("");
  return `M${points[0][0]} ${round(points[0][1])}${forward}L${last[0]} ${round(last[1] + width)}${back}Z`;
}

/**
 * Lays out a journey as a left-to-right Sankey. Deterministic: nodes are ordered by column, then stage before exits
 * (OUTCOME_ORDER), whatever order the response lists them in. Band widths are proportional to their value, with a
 * minimum of SANKEY.minBand. A band that skips a column (e.g. All applications → Interviewing) runs in a lane
 * reserved above that column's nodes: it leaves and enters its nodes at the top of their stacks and is routed through
 * its lane position in every column it skips, so it never crosses a node it doesn't connect.
 */
export function layoutJourney(journey: Journey): SankeyLayout {
  const sorted = [...journey.nodes].sort(nodeOrder);
  const byId = new Map(sorted.map((node) => [node.id, node]));
  const links = journey.links.filter((link) => byId.has(link.source) && byId.has(link.target));
  const maxColumn = Math.max(1, ...sorted.map((node) => node.column));
  const columns = Array.from({ length: maxColumn + 1 }, (_, column) => sorted.filter((node) => node.column === column));
  const tallest = Math.max(1, ...columns.map((nodes) => nodes.length));
  const scale = Math.min(SANKEY.maxPerApplication, (SANKEY.flowHeight - SANKEY.gap * (tallest - 1)) / Math.max(1, journey.flow_total));
  const widthOf = (value: number) => Math.max(SANKEY.minBand, value * scale);
  const linkWidth = new Map(links.map((link) => [linkKey(link), widthOf(link.value)]));
  const sum = (items: JourneyLink[]) => items.reduce((total, link) => total + linkWidth.get(linkKey(link))!, 0);
  const skips = (link: JourneyLink) => byId.get(link.target)!.column - byId.get(link.source)!.column > 1;
  // Each skipping band keeps one offset from the top of every lane it passes through; a lane is as tall as its
  // lowest band reaches.
  const laneOffset = new Map<string, number>();
  let laneUsed = 0;
  for (const link of links.filter(skips).sort((a, b) => (linkKey(a) < linkKey(b) ? -1 : 1))) {
    laneOffset.set(linkKey(link), laneUsed);
    laneUsed += linkWidth.get(linkKey(link))!;
  }
  const columnX = (column: number) => round(SANKEY.left + column * (SANKEY.width - SANKEY.left - SANKEY.right - SANKEY.nodeWidth) / maxColumn);

  const placed = new Map<string, PlacedNode>();
  let bottom = 0;
  columns.forEach((nodes, column) => {
    const lane = Math.max(0, ...links.filter((link) => byId.get(link.source)!.column < column && column < byId.get(link.target)!.column)
      .map((link) => laneOffset.get(linkKey(link))! + linkWidth.get(linkKey(link))!));
    let y = SANKEY.top + (lane > 0 ? lane + SANKEY.gap : 0);
    for (const node of nodes) {
      const inflow = sum(links.filter((link) => link.target === node.id));
      const outflow = sum(links.filter((link) => link.source === node.id)) + (node.remaining > 0 ? widthOf(node.remaining) : 0);
      const height = Math.max(inflow, outflow, SANKEY.minBand);
      const slot = Math.max(height, SANKEY.labelSlot);
      placed.set(node.id, { ...node, displayLabel: displayLabel(node), x: columnX(column), y: y + (slot - height) / 2, height });
      y += slot + SANKEY.gap;
    }
    bottom = Math.max(bottom, y - SANKEY.gap);
  });

  // Stack bands inside each node in the order of the node at their other end, top to bottom.
  const sourceY = new Map<string, number>();
  const targetY = new Map<string, number>();
  const position = (node: PlacedNode) => [node.y, node.column, node.id] as const;
  const compare = (a: readonly [number, number, string], b: readonly [number, number, string]) =>
    a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0);
  for (const node of placed.values()) {
    let y = node.y;
    // Skipping bands first, so they leave (and enter) at the top, on the side of their lane.
    const skipFirst = (a: JourneyLink, b: JourneyLink) => Number(skips(b)) - Number(skips(a));
    for (const link of links.filter((item) => item.source === node.id).sort((a, b) => skipFirst(a, b) || compare(position(placed.get(a.target)!), position(placed.get(b.target)!)))) {
      sourceY.set(linkKey(link), y);
      y += linkWidth.get(linkKey(link))!;
    }
    y = node.y;
    for (const link of links.filter((item) => item.target === node.id).sort((a, b) => skipFirst(a, b) || compare(position(placed.get(a.source)!), position(placed.get(b.source)!)))) {
      targetY.set(linkKey(link), y);
      y += linkWidth.get(linkKey(link))!;
    }
  }

  const nodes = [...placed.values()];
  const placedLinks = links
    .map((link): PlacedLink => {
      const key = linkKey(link);
      const source = placed.get(link.source)!;
      const target = placed.get(link.target)!;
      const width = linkWidth.get(key)!;
      return {
        ...link, key, tone: toneOf(target), width, sourceY: sourceY.get(key)!, targetY: targetY.get(key)!,
        path: ribbon([
          [round(source.x + SANKEY.nodeWidth), sourceY.get(key)!],
          ...columns.slice(source.column + 1, target.column).map((_, index): [number, number] => [
            round(columnX(source.column + 1 + index) + SANKEY.nodeWidth / 2), SANKEY.top + laneOffset.get(key)!,
          ]),
          [target.x, targetY.get(key)!],
        ], width),
      };
    })
    .sort((a, b) => nodes.indexOf(placed.get(a.source)!) - nodes.indexOf(placed.get(b.source)!) || a.sourceY - b.sourceY);
  // The root's label (name over a large count) needs about 56 units around its centre.
  const height = Math.ceil(Math.max(bottom, SANKEY.top + 56) + SANKEY.bottom);
  return { width: SANKEY.width, height, nodes, links: placedLinks };
}
