import type { Journey, JourneyLink, JourneyNode } from "../api/types";
import { OUTCOME_ORDER, ROOT_ID, displayLabel, linkKey, toneOf, type Tone } from "./model";

/** Geometry in viewBox units. The drawing scales to its container; the height grows with the data. */
export const SANKEY = {
  /** Least drawing width. 1056 units render at 930px with 11px labels. With wrapped long labels and SANKEY.bend, even
   * every round stage and offer outcome (~1,400 units, ~1,230px) fits the ~1,316px chart box of a 1440px desktop. */
  width: 1056,
  /** Room left of the root node for its label and count. */
  left: 150,
  /** Least room right of the last column for its labels (more when they are longer). */
  right: 120,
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
  /** Label font size in viewBox units (styles.css `.journey-node text`). */
  labelFont: 12.5,
  /** Smallest label size the drawing may render at, in CSS px; see minRenderedWidth. */
  minLabelPx: 11,
  /** Width allowed per label character (12.5px sans, semibold name). Measured in Chromium with the fallback sans font: 7.3 to 8.0 per character, so this is the widest seen. */
  charWidth: 8,
  /** Gap between a label's name and its count, and between a node and its label. */
  labelGap: 6,
  /** Height of a one-line label's box. */
  labelHeight: 16,
  /** A label wider than this on one line (name, gap and count) wraps onto two lines at a space; see labelLines. */
  wrapWidth: 130,
  /** Distance between the lines of a wrapped label (1.2 × labelFont). */
  lineHeight: 15,
  /** Height of the title and subtitle an exported picture gets above the chart. */
  exportHeader: 64,
  /** Room a band keeps to bend between the end of one column's labels and the next column (twice this after the
   * root, which fans out to every first step). 56 rather than 72 so the widest journey fits a 1440px desktop. */
  bend: 56,
} as const;

/**
 * The narrowest the drawing may render, in CSS px: below this its labels would be smaller than SANKEY.minLabelPx
 * (rendered size = labelFont × rendered width / layout width). The SVG fills its box when the box is wider and
 * scrolls sideways inside it otherwise (every phone and narrow window: even the least drawing needs 930px, and every
 * round stage and offer outcome ~1,400 units, ~1,230px), so it keeps readable labels and visible thin bands instead of
 * shrinking into the box.
 */
export function minRenderedWidth(layout: { width: number }): number {
  return Math.ceil((layout.width * SANKEY.minLabelPx) / SANKEY.labelFont);
}

/** Where a node's label is drawn, in viewBox units (estimated from text length, see SANKEY.charWidth). */
export type LabelBox = { x: number; y: number; width: number; height: number };
export type PlacedNode = JourneyNode & {
  displayLabel: string;
  /** The label's name, one entry per drawn line (the count follows the last); the root's is always one line. */
  labelLines: string[];
  x: number; y: number; height: number; labelBox: LabelBox;
};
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

/** The root's label: its name (12.5px) over its count (30px, about 0.58em a digit); the wider line sets the width. */
const rootLabelWidth = (node: JourneyNode) =>
  Math.ceil(Math.max(displayLabel(node).length * SANKEY.charWidth, String(node.value).length * 17.5));

const round = (value: number) => Math.round(value * 10) / 10;

/** Width of a label line in viewBox units; the line with the count adds the count and the gap before it. */
const lineWidth = (text: string, count?: string) =>
  count === undefined ? Math.ceil(text.length * SANKEY.charWidth) : Math.ceil((text.length + count.length) * SANKEY.charWidth) + SANKEY.labelGap;

/**
 * A non-root label's lines and width. One line unless that is wider than SANKEY.wrapWidth; then two, split at the
 * space that makes the wider line narrowest (the earliest such space on a tie), so long exit names such as "Withdrew
 * after 3rd+ round" don't set a wide column. A name without a space stays on one line.
 */
function labelLines(node: JourneyNode): { lines: string[]; width: number } {
  const name = displayLabel(node);
  const count = String(node.value);
  const single = { lines: [name], width: lineWidth(name, count) };
  if (single.width <= SANKEY.wrapWidth) return single;
  let best = single;
  for (let at = name.indexOf(" "); at > 0; at = name.indexOf(" ", at + 1)) {
    const lines = [name.slice(0, at), name.slice(at + 1)];
    const width = Math.max(lineWidth(lines[0]), lineWidth(lines[1], count));
    if (width < best.width) best = { lines, width };
  }
  return best;
}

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
 *
 * Labels sit right of their node (the root's, left of it), centred on it. So that no band runs under a label that
 * is not its own, every column is as wide as its longest label, bands leave a labelled node level until past that
 * width, and a lane band stays level through a column's labels before it bends down to its target. The drawing
 * widens (never narrows) to make room.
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
  // Label width per column (the root's label is on the left and needs none) and the x of every column.
  const labels = new Map(sorted.map((node) => [node.id, labelLines(node)]));
  const labelWidth = (node: JourneyNode) => labels.get(node.id)!.width;
  const labelRoom = columns.map((nodes, column) => (column === 0 ? 0 : Math.max(0, ...nodes.map(labelWidth))));
  // Labels end a little before the bands bend.
  const labelEnd = (column: number) => SANKEY.nodeWidth + SANKEY.labelGap + labelRoom[column] + SANKEY.labelGap;
  const least = Array.from({ length: maxColumn }, (_, column) => labelEnd(column) + (column === 0 ? 2 * SANKEY.bend : SANKEY.bend));
  const right = Math.max(SANKEY.right, labelEnd(maxColumn));
  const leastTotal = least.reduce((total, value) => total + value, 0);
  const width = Math.max(SANKEY.width, Math.ceil(SANKEY.left + leastTotal + right));
  const spare = (width - right - SANKEY.left - leastTotal) / maxColumn;
  const columnXs = least.reduce<number[]>((xs, value) => [...xs, xs[xs.length - 1] + value + spare], [SANKEY.left]);
  const columnX = (column: number) => round(columnXs[column]);
  /** Where a band leaving this column's nodes may start to bend: past the labels. */
  const bendX = (column: number) => round(columnX(column) + (column === 0 ? SANKEY.nodeWidth : labelEnd(column)));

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
      const lines = node.id === ROOT_ID ? [displayLabel(node)] : labels.get(node.id)!.lines;
      const extraLines = (lines.length - 1) * SANKEY.lineHeight;
      const slot = Math.max(height, SANKEY.labelSlot + extraLines);
      const top = y + (slot - height) / 2;
      const x = columnX(column);
      const centre = top + height / 2;
      const labelHeight = SANKEY.labelHeight + extraLines;
      const labelBox: LabelBox = node.id === ROOT_ID
        // Name over a large count: about 56 units tall, right-aligned against the node.
        ? { x: x - 10 - rootLabelWidth(node), y: centre - 28, width: rootLabelWidth(node), height: 56 }
        : { x: x + SANKEY.nodeWidth + SANKEY.labelGap, y: centre - labelHeight / 2, width: labelWidth(node), height: labelHeight };
      placed.set(node.id, { ...node, displayLabel: displayLabel(node), labelLines: lines, x, y: top, height, labelBox });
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
          ...(source.column > 0 ? [[bendX(source.column), sourceY.get(key)!] as [number, number]] : []),
          // Through each skipped column the band stays level in its lane until past that column's labels.
          ...columns.slice(source.column + 1, target.column).flatMap((_, index): Array<[number, number]> => {
            const column = source.column + 1 + index;
            const laneY = SANKEY.top + laneOffset.get(key)!;
            return [[round(columnX(column) + SANKEY.nodeWidth / 2), laneY], [bendX(column), laneY]];
          }),
          [target.x, targetY.get(key)!],
        ], width),
      };
    })
    .sort((a, b) => nodes.indexOf(placed.get(a.source)!) - nodes.indexOf(placed.get(b.source)!) || a.sourceY - b.sourceY);
  // The root's label (name over a large count) needs about 56 units around its centre.
  const height = Math.ceil(Math.max(bottom, SANKEY.top + 56) + SANKEY.bottom);
  return { width, height, nodes, links: placedLinks };
}
