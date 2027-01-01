/**
 * A workflow graph in miniature (the preview's `MiniGraph` / `GrowingGraph`):
 * the steps' real kinds as tiles, joined by quiet curves. The start page's
 * template cards draw it in once and light it on hover. Written from scratch
 * because no ready-made component draws a workflow thumbnail; the tiles wear
 * the step picker's accent tile look. Motion is transform / opacity and the SVG
 * path's length; reduced motion draws it at once.
 */
import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { kindMeta, WORKFLOW_KIND_TILE } from "@/shared/lib/workflowKinds";
import { miniGraph, type MiniGraphSpec } from "@/shared/lib/workflowMiniGraph";

/** The drawing's box (SVG units) and tile size; the card scales it to its width. */
const W = 300;
const H = 92;
const TILE = 26;

export function WorkflowMiniGraph({ spec, lit = false }: { spec: MiniGraphSpec; lit?: boolean }) {
  const reduce = useReducedMotion() ?? false;
  const graph = React.useMemo(() => miniGraph(spec), [spec]);
  const at = (i: number) => {
    const tile = graph.tiles[i]!;
    return { x: (W - TILE) * tile.x, y: (H - TILE) * tile.y };
  };
  return (
    <div
      aria-hidden
      data-testid="template-mini-graph"
      className="relative mx-auto w-full"
      style={{ maxWidth: W, aspectRatio: `${W} / ${H}` }}
    >
      <svg viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 h-full w-full overflow-visible">
        {graph.links.map(({ from, to }, k) => {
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
                delay: 0.15 + graph.tiles[from]!.column * 0.08,
              }}
            />
          );
        })}
      </svg>
      {graph.tiles.map((tile, i) => {
        const meta = kindMeta(tile.kind);
        const Icon = meta.icon;
        const pos = at(i);
        return (
          <motion.span
            key={tile.id}
            className={cn(
              WORKFLOW_KIND_TILE,
              "absolute aspect-square rounded-full [&_svg]:h-3.5 [&_svg]:w-3.5",
            )}
            style={
              {
                left: `${(pos.x / W) * 100}%`,
                top: `${(pos.y / H) * 100}%`,
                width: `${(TILE / W) * 100}%`,
                "--wf-accent": meta.accent,
              } as React.CSSProperties
            }
            initial={reduce ? false : { opacity: 0, scale: 0.7 }}
            animate={{ opacity: 1, scale: lit && !reduce ? 1.06 : 1 }}
            transition={{
              duration: 0.24,
              ease: EASE_ENTER,
              delay: (lit ? 0 : 0.05) + tile.column * (lit ? 0.07 : 0.06),
            }}
          >
            <Icon aria-hidden />
          </motion.span>
        );
      })}
    </div>
  );
}
