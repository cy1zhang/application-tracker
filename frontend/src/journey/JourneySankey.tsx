import { useId, type KeyboardEvent } from "react";

import { SANKEY, minRenderedWidth, type PlacedLink, type PlacedNode, type SankeyLayout } from "./layout";
import { ROOT_ID, type Selection } from "./model";

type Props = {
  layout: SankeyLayout;
  /** Accessible name and SVG <title>. */
  title: string;
  /** SVG <desc>: what the chart shows and how to read the root. */
  description: string;
  selection: Selection | null;
  onSelect: (selection: Selection) => void;
};

export function applicationCount(count: number): string {
  return `${count} application${count === 1 ? "" : "s"}`;
}

export function linkName(link: PlacedLink, nodes: Map<string, PlacedNode>): string {
  return `${nodes.get(link.source)!.displayLabel} → ${nodes.get(link.target)!.displayLabel}`;
}

function activate(event: KeyboardEvent, select: () => void) {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  select();
}

/**
 * The journey as an inline SVG drawn from a precomputed layout (layout.ts). Bands and nodes are buttons (Tab, then
 * Enter or Space); labels repeat names and counts as text, so colour is never the only cue. Fills come from CSS
 * classes over the status tokens (styles.css, "Journey").
 */
export function JourneySankey({ layout, title, description, selection, onSelect }: Props) {
  const titleId = useId();
  const descId = useId();
  const nodes = new Map(layout.nodes.map((node) => [node.id, node]));
  const selectedNode = selection?.kind === "node" ? selection.id : null;
  const highlighted = (link: PlacedLink) =>
    selection?.kind === "link" ? selection.key === link.key
      : selectedNode !== null && (selectedNode === ROOT_ID ? link.source : link.target) === selectedNode;

  return (
    <svg
      className="journey-sankey" viewBox={`0 0 ${layout.width} ${layout.height}`} role="group"
      style={{ minWidth: `${minRenderedWidth(layout)}px`, maxWidth: `${layout.width}px` }}
      aria-labelledby={titleId} aria-describedby={descId} data-selection={selection ? "" : undefined}
    >
      <title id={titleId}>{title}</title>
      <desc id={descId}>{description}</desc>
      <g>
        {layout.links.map((link) => {
          const name = `${linkName(link, nodes)}: ${applicationCount(link.value)}`;
          const pressed = selection?.kind === "link" && selection.key === link.key;
          const select = () => onSelect({ kind: "link", key: link.key });
          return (
            <path
              key={link.key} d={link.path} className="journey-band" data-tone={link.tone}
              data-highlighted={highlighted(link) ? "" : undefined}
              role="button" tabIndex={0} aria-label={name} aria-pressed={pressed}
              onClick={select} onKeyDown={(event) => activate(event, select)}
            >
              <title>{name}</title>
            </path>
          );
        })}
      </g>
      <g>
        {layout.nodes.map((node) => {
          const root = node.id === ROOT_ID;
          const centre = node.y + node.height / 2;
          const select = () => onSelect({ kind: "node", id: node.id });
          const name = `${node.displayLabel}: ${applicationCount(node.value)}`;
          return (
            <g
              key={node.id} className="journey-node" data-selected={selectedNode === node.id ? "" : undefined}
              role="button" tabIndex={0} aria-label={name} aria-pressed={selectedNode === node.id}
              onClick={select} onKeyDown={(event) => activate(event, select)}
            >
              <title>{name}</title>
              <rect x={node.x} y={node.y} width={SANKEY.nodeWidth} height={node.height} />
              {root ? (
                <text x={node.x - 10} y={centre} textAnchor="end" aria-hidden="true">
                  <tspan className="journey-label-name" x={node.x - 10} dy="-0.4em">{node.displayLabel}</tspan>
                  <tspan className="journey-label-total" x={node.x - 10} dy="1.25em">{node.value}</tspan>
                </text>
              ) : (
                // A wrapped label's lines are centred on the node together: the first baseline rises half a line per
                // extra line (1.2em line height, as SANKEY.lineHeight); the count follows the last line.
                <text x={node.x + SANKEY.nodeWidth + 6} y={centre} aria-hidden="true">
                  {node.labelLines.map((line, index) => (
                    <tspan
                      key={index} className="journey-label-name" x={node.x + SANKEY.nodeWidth + 6}
                      dy={index === 0 ? `${0.35 - 0.6 * (node.labelLines.length - 1)}em` : "1.2em"}
                    >
                      {line}
                    </tspan>
                  ))}
                  <tspan className="journey-label-count" dx="6">{node.value}</tspan>
                </text>
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
}
