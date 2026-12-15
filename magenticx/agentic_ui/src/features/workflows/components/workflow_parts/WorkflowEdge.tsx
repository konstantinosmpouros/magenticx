import * as React from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  Position,
  getBezierPath,
  useInternalNode,
  useReactFlow,
  type Edge,
  type EdgeProps,
} from "@xyflow/react";
import { Plus, X } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import type { WorkflowEdgeData } from "@/shared/lib/types";
import { edgeTone } from "@/features/workflows/lib/nodeCard";
import { arrowHeadPath, backEdgePath, backEdgePathTB } from "@/features/workflows/lib/layout";
import { CANVAS_TOOL_BUTTON } from "@/features/workflows/lib/consts";
import { useTranslation } from "react-i18next";

type WorkflowEdgeProps = EdgeProps<Edge<WorkflowEdgeData>>;

/** A target this far left of (or this close to) its source gets the arc, not an S-curve. */
const BACK_THRESHOLD = 32;

/**
 * The shared workflow edge (run view and builder): a smooth bezier from a
 * source handle on a card's right edge to the target handle on the next
 * card's left, ending in one small arrowhead. An edge that closes a loop —
 * flagged `back` by the layout, or simply pointing back left — runs as an arc
 * under the cards instead, so it never cuts through one. Branch names are on
 * the cards, next to their handles, never on the line.
 *
 * View mode reads the run: the taken path lit, a flowing dash into a running
 * node (the edge's `animated` flag; off under reduced motion), a red tint into
 * a failed one, branches the run did not take muted. Edit mode: a delete
 * button comes up on hover or selection — `data.onDelete`, else React Flow's
 * `deleteElements` (so a controlled canvas sees it in `onEdgesChange`) — and
 * one insert "+" at the edge's middle. A touch screen (no hover) keeps that
 * "+" in sight on a plain edge; on a fan-out or fan-in edge (`data.dense`),
 * whose middles crowd together, only once the edge is picked (tapped).
 */
export function WorkflowEdge({
  id,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  data,
  selected,
  style,
}: WorkflowEdgeProps) {
  const { t } = useTranslation("workflows");
  const { deleteElements } = useReactFlow();
  const [hovered, setHovered] = React.useState(false);
  const sourceNode = useInternalNode(source);
  const targetNode = useInternalNode(target);
  const mode = data?.mode ?? "view";
  const tone = edgeTone(data ?? {});
  const tb = data?.direction === "TB";
  const back = Boolean(data?.back) || (tb ? targetY < sourceY + BACK_THRESHOLD : targetX < sourceX + BACK_THRESHOLD);

  let path: string;
  let mid: { x: number; y: number };
  if (back && tb) {
    const left = (node: typeof sourceNode) => (node ? node.internals.positionAbsolute.x : sourceX);
    const sideX = data?.sideX ?? Math.min(left(sourceNode), left(targetNode)) - 28;
    ({ path, mid } = backEdgePathTB({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, sideX));
  } else if (back) {
    // The arc's floor: as the layout said, else under both cards.
    const bottom = (node: typeof sourceNode) =>
      node ? node.internals.positionAbsolute.y + (node.measured.height ?? node.height ?? 0) : 0;
    const floorY = data?.floorY ?? Math.max(bottom(sourceNode), bottom(targetNode), sourceY, targetY) + 36;
    ({ path, mid } = backEdgePath({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, floorY));
  } else {
    const [bezier, labelX, labelY] = getBezierPath({
      sourceX,
      sourceY,
      sourcePosition: tb ? Position.Bottom : Position.Right,
      targetX,
      targetY,
      targetPosition: tb ? Position.Top : Position.Left,
    });
    path = bezier;
    mid = { x: labelX, y: labelY };
  }

  const remove = (event: React.SyntheticEvent) => {
    event.stopPropagation();
    if (data?.onDelete) data.onDelete(id);
    else void deleteElements({ edges: [{ id }] });
  };
  const showTools = mode === "edit" && (hovered || selected);
  const canInsert = mode === "edit" && Boolean(data?.onInsert) && !back;

  return (
    <>
      <g
        className={cn(
          "workflow-edge",
          `is-${tone}`,
          back && "is-back",
          selected && "is-selected",
          data?.drop && "is-drop",
        )}
        data-tone={tone}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        {tone === "running" ? <path d={path} className="workflow-edge-glow" fill="none" /> : null}
        <BaseEdge id={id} path={path} style={style} interactionWidth={18} />
        <path
          d={arrowHeadPath(tb ? { x: targetX, y: targetY + 1 } : { x: targetX + 1, y: targetY }, 7, 3.5, tb ? "TB" : "LR")}
          className="workflow-edge-arrow"
          aria-hidden
        />
      </g>
      {mode === "edit" ? (
        <EdgeLabelRenderer>
          {/* The edge's tools at its middle: insert a step ("+") and delete. */}
          <div
            className={cn(
              "workflow-edge-tools nodrag nopan absolute flex items-center gap-1",
              showTools && "is-on",
              data?.dense && "is-dense",
            )}
            data-edge={id}
            style={{ transform: `translate(-50%, -50%) translate(${mid.x}px, ${mid.y}px)` }}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
          >
            {/* Kept at the header's button size on screen however far out the canvas is zoomed. */}
            <span className="workflow-canvas-tool-scale flex items-center gap-1">
              {canInsert ? (
                <button
                  type="button"
                  className={cn(
                    CANVAS_TOOL_BUTTON,
                    "workflow-edge-btn workflow-edge-insert border border-border/70 bg-card text-muted-foreground shadow-[0_4px_12px_-6px_hsl(var(--foreground)/0.4)] transition-[opacity,transform,color,background-color] [--touch-hit-w:32px] hover:border-primary/60 hover:bg-primary hover:text-primary-foreground",
                  )}
                  aria-label={t("edge.insertHere")}
                  title={t("edge.insert")}
                  onClick={(event) => {
                    event.stopPropagation();
                    data?.onInsert?.(id, event.currentTarget.getBoundingClientRect());
                  }}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden />
                </button>
              ) : null}
              <button
                type="button"
                className={cn(
                  CANVAS_TOOL_BUTTON,
                  "workflow-edge-btn workflow-edge-delete border border-border/70 bg-card text-muted-foreground shadow-[0_4px_12px_-6px_hsl(var(--foreground)/0.4)] transition-[opacity,transform,color,background-color] [--touch-hit-w:32px] hover:bg-destructive hover:text-destructive-foreground",
                )}
                aria-label={data?.branch ? t("edge.deleteBranch", { branch: data.branch }) : t("edge.delete")}
                title={t("edge.delete")}
                onClick={remove}
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </span>
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}

export default WorkflowEdge;
