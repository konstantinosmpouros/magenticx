/**
 * A workflow graph in miniature (the preview's `MiniGraph` / `GrowingGraph`):
 * the steps' real kinds as tiles, joined by quiet curves. The start page's
 * template cards draw it in once and light it on hover; the chat's build card
 * (`grow`) adds the tiles one by one as the Workflow builder adds steps, and
 * its draft tile shows the finished draft. Shared since the chat and the
 * workflows feature both draw it. Written from scratch because no ready-made
 * component draws a workflow thumbnail; the tiles wear the step picker's
 * accent tile look. Motion is transform / opacity and the SVG path's length;
 * reduced motion draws it at once.
 *
 * `fit` is the chat card's header (fitView-style): the box is cropped to the
 * rows in use and is as wide as the graph's columns need (`miniGraphWidth`),
 * then drawn as large as its container allows (a `container-type: size`
 * parent) — a long or branching graph scales down to fit, a short chain is
 * capped at 1.25× so it never balloons; the whole graph is always visible.
 */
import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { kindMeta, WORKFLOW_KIND_TILE } from "@/shared/lib/workflowKinds";
import { miniGraph, miniGraphWidth, MINI_GRAPH_TILE, type MiniGraphSpec } from "@/shared/lib/workflowMiniGraph";

/** The drawing's box (SVG units) and tile size; the card scales it to its width. */
const W = 300;
const H = 92;
const TILE = MINI_GRAPH_TILE;

/** The breathing room a fitted box keeps above and below its tiles (SVG units). */
const FIT_PAD = 4;

/** How long a growing graph waits between two new tiles (ms). */
const GROW_STEP_MS = 250;

/**
 * How many of `total` tiles a growing graph shows: one more every
 * `GROW_STEP_MS` until all are in, so a patch that adds four steps grows
 * smoothly. Starts from everything when not growing or with reduced motion.
 */
function useGrowingCount(total: number, grow: boolean, reduce: boolean): number {
  const [shown, setShown] = React.useState(grow && !reduce ? 0 : total);
  React.useEffect(() => {
    // Not growing, or the graph shrank (a step removed): show what there is.
    if (!grow || reduce || shown > total) {
      setShown(total);
      return;
    }
    if (shown === total) return;
    const timer = window.setTimeout(() => setShown((n) => Math.min(total, n + 1)), GROW_STEP_MS);
    return () => window.clearTimeout(timer);
  }, [grow, reduce, shown, total]);
  return Math.min(shown, total);
}

export function WorkflowMiniGraph({
  spec,
  lit = false,
  grow = false,
  pulseId,
  fit = false,
  testId = "template-mini-graph",
}: {
  spec: MiniGraphSpec;
  lit?: boolean;
  /** New steps come in one by one (the chat's build card); off: drawn in at once. */
  grow?: boolean;
  /** A step that pulses softly (the one being changed). */
  pulseId?: string;
  /** Fit the whole graph into a `container-type: size` parent (the chat card's strip). */
  fit?: boolean;
  testId?: string;
}) {
  const reduce = useReducedMotion() ?? false;
  const graph = React.useMemo(() => miniGraph(spec), [spec]);
  const shown = useGrowingCount(graph.tiles.length, grow, reduce);
  // The box's top edge and height in SVG units: the whole drawing, or (fit)
  // just the band between the highest and lowest tile.
  const [top, height] = React.useMemo(() => {
    if (!fit || !graph.tiles.length) return [0, H];
    const ys = graph.tiles.map((tile) => (H - TILE) * tile.y);
    const first = Math.max(0, Math.min(...ys) - FIT_PAD);
    return [first, Math.min(H, Math.max(...ys) + TILE + FIT_PAD) - first];
  }, [fit, graph]);
  // The drawing's width: fixed for the template cards, the columns' own for a fitted graph.
  const w = fit ? miniGraphWidth(graph) : W;
  const at = (i: number) => {
    const tile = graph.tiles[i]!;
    return { x: (w - TILE) * tile.x, y: (H - TILE) * tile.y };
  };
  return (
    <div
      aria-hidden
      data-testid={testId}
      data-shown={shown}
      className={cn("relative mx-auto", !fit && "w-full")}
      style={
        fit
          ? {
              width: `min(100cqw, calc(100cqh * ${w / height}), ${Math.round(w * 1.25)}px)`,
              aspectRatio: `${w} / ${height}`,
            }
          : { maxWidth: W, aspectRatio: `${W} / ${height}` }
      }
    >
      <svg viewBox={`0 ${top} ${w} ${height}`} className="absolute inset-0 h-full w-full overflow-visible">
        {graph.links.map(({ from, to }, k) => {
          if (from >= shown || to >= shown) return null;
          const p = at(from);
          const q = at(to);
          const x1 = p.x + TILE;
          const y1 = p.y + TILE / 2;
          const x2 = q.x;
          const y2 = q.y + TILE / 2;
          const mx = (x1 + x2) / 2;
          return (
            <motion.path
              key={`${from}-${to}-${k}`}
              d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
              fill="none"
              strokeWidth={1.5}
              strokeLinecap="round"
              className={cn(
                "transition-[stroke] duration-200",
                lit ? "stroke-primary/70" : "stroke-muted-foreground/45",
              )}
              initial={reduce ? false : { pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{
                duration: 0.5,
                ease: EASE_ENTER,
                delay: grow ? 0 : 0.15 + graph.tiles[from]!.column * 0.08,
              }}
            />
          );
        })}
      </svg>
      {graph.tiles.map((tile, i) => {
        if (i >= shown) return null;
        const meta = kindMeta(tile.kind);
        const pulsing = pulseId === tile.id && !reduce;
        const Icon = meta.icon;
        const pos = at(i);
        return (
          <motion.span
            key={tile.id}
            layout={grow && !reduce ? "position" : false}
            className={cn(
              WORKFLOW_KIND_TILE,
              "absolute aspect-square rounded-full [&_svg]:h-3.5 [&_svg]:w-3.5",
            )}
            style={
              {
                left: `${(pos.x / w) * 100}%`,
                top: `${((pos.y - top) / height) * 100}%`,
                width: `${(TILE / w) * 100}%`,
                "--wf-accent": meta.accent,
              } as React.CSSProperties
            }
            initial={reduce ? false : { opacity: 0, scale: 0.7 }}
            animate={
              pulsing
                ? { opacity: 1, scale: [1, 1.12, 1] }
                : { opacity: 1, scale: lit && !reduce ? 1.06 : 1 }
            }
            transition={
              pulsing
                ? { duration: 1.2, repeat: Infinity, ease: "easeInOut" }
                : {
                    duration: 0.24,
                    ease: EASE_ENTER,
                    delay: grow ? 0 : (lit ? 0 : 0.05) + tile.column * (lit ? 0.07 : 0.06),
                  }
            }
          >
            <Icon aria-hidden />
          </motion.span>
        );
      })}
    </div>
  );
}
