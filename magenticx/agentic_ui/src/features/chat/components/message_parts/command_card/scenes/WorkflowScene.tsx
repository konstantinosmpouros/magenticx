/**
 * The workflow's scene: its steps are modules that land on a board and are
 * wired to each other, each in its kind's colour (`shared/lib/workflowKinds`),
 * with a signal passing through while it is built. At rest it is a finished
 * circuit. A long or branching workflow shows small modules, always all of
 * them (`lib/workflowBoard`).
 */
import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import { motion, useReducedMotion } from "framer-motion";

import type { WorkflowBuildGraph } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { kindMeta } from "@/shared/lib/workflowKinds";
import { workflowBoard } from "@/features/chat/lib/workflowBoard";
import { SCENE_HEIGHT } from "../CommandCard";
import { useCardOnScreen, useCardTransition } from "../cardMotion";

/** Steps added together land one after the other (s apart), and are all there soon however many. */
const LAND_EVERY = 0.12;
const LAND_WITHIN = 0.9;
/** A module this small has no room for an icon: its colour says the kind. */
const ICON_FROM = 15;

/** A wire's turn in the signal (s), in `styles/cards.css`. */
const turn = (at: number, every: number) => ({ "--card-at": `${(at * every).toFixed(2)}s` }) as CSSProperties;

const EMPTY: WorkflowBuildGraph = { nodes: [], edges: [] };

export function WorkflowScene({
  width,
  graph,
  building,
  troubled,
}: {
  width: number;
  graph: WorkflowBuildGraph | null;
  /** Steps are still being added or checked. */
  building: boolean;
  /** The steps with something left to fix. */
  troubled: ReadonlySet<string>;
}) {
  const reduce = useReducedMotion() ?? false;
  const onScreen = useCardOnScreen();
  const transition = useCardTransition();
  const spec = graph ?? EMPTY;
  const board = useMemo(() => workflowBoard(spec, width, SCENE_HEIGHT), [spec, width]);
  const nodes = useMemo(() => new Map(spec.nodes.map((node) => [node.id, node])), [spec]);

  // How many steps were there before this change: the ones after them land in turn.
  const settled = useRef(0);
  const before = settled.current;
  useEffect(() => {
    settled.current = spec.nodes.length;
  }, [spec]);
  // The signal passes once when the work ends in front of the reader, never in an answer read later.
  const sawBuilding = useRef(building);
  const newest = building ? spec.nodes[spec.nodes.length - 1]?.id : undefined;
  const signal = building ? "card-signal" : sawBuilding.current ? "card-signal-once" : null;

  return (
    <div className="absolute inset-0 bg-background bg-[radial-gradient(hsl(var(--muted-foreground)/0.24)_1px,transparent_1.2px)] [background-position:4px_4px] [background-size:16px_16px]">
      {board.wires.map((wire) => {
        const { accent } = kindMeta(nodes.get(wire.from)?.kind ?? "");
        return (
          <div key={wire.id} className="absolute inset-0" style={{ "--wf-accent": accent } as CSSProperties}>
            <motion.svg
              key={wire.path}
              className={cn(
                "absolute inset-0",
                building ? "stroke-muted-foreground" : "stroke-[hsl(var(--wf-accent))]",
              )}
              width={width}
              height={SCENE_HEIGHT}
              fill="none"
              initial={{ opacity: 0 }}
              animate={{ opacity: building ? 0.5 : 0.85 }}
              transition={transition({ duration: 0.25, delay: 0.1 })}
            >
              <path d={wire.path} strokeWidth="2" />
            </motion.svg>
            {signal && onScreen && !reduce ? (
              // A drawing of its own, so that only its opacity moves and nothing is painted again.
              <svg
                key={signal}
                className={cn("card-loop absolute inset-0 stroke-[hsl(var(--wf-accent))]", signal)}
                style={turn(wire.turn, building ? 0.22 : 0.14)}
                width={width}
                height={SCENE_HEIGHT}
                fill="none"
              >
                <path d={wire.path} strokeWidth={building ? 3 : 5} strokeLinecap="round" />
              </svg>
            ) : null}
          </div>
        );
      })}
      {building && board.next ? (
        <span
          className="absolute rounded-xl border-[1.5px] border-dashed border-muted-foreground/45"
          style={{ left: board.next.x, top: board.next.y, width: board.width, height: board.height }}
        />
      ) : null}
      {board.modules.map(({ id, x, y }, index) => {
        const node = nodes.get(id)!;
        const meta = kindMeta(node.kind);
        const Icon = meta.icon;
        const wrong = troubled.has(id);
        const now = id === newest;
        const wait = Math.min(Math.max(0, index - before) * LAND_EVERY, LAND_WITHIN);
        return (
          <motion.div
            key={id}
            className={cn(
              "absolute left-0 top-0 bg-card bg-[linear-gradient(hsl(var(--wf-accent)/0.13),hsl(var(--wf-accent)/0.13))]",
              wrong
                ? "shadow-[0_0_0_2px_hsl(var(--warning)),0_3px_10px_-4px_hsl(var(--scrim)/0.4)]"
                : now
                  ? "shadow-[0_0_0_2px_hsl(var(--wf-accent)),0_3px_10px_-4px_hsl(var(--scrim)/0.4)]"
                  : "shadow-[0_0_0_1px_hsl(var(--wf-accent)/0.42),0_3px_10px_-4px_hsl(var(--scrim)/0.4)]",
            )}
            style={
              {
                "--wf-accent": meta.accent,
                width: board.width,
                height: board.height,
                borderRadius: Math.min(12, board.width / 3),
              } as CSSProperties
            }
            initial={building && !reduce ? { opacity: 0, scale: 1.14, x, y } : false}
            animate={{ opacity: 1, scale: 1, x, y }}
            transition={transition({ type: "spring", stiffness: 520, damping: 26, delay: wait })}
            data-testid="workflow-module"
            data-kind={node.kind}
            data-troubled={wrong || undefined}
          >
            {board.named ? (
              <>
                <Icon className="absolute left-2 top-2 h-[18px] w-[18px] text-[color-mix(in_srgb,hsl(var(--wf-accent))_74%,hsl(var(--foreground)))]" />
                <span
                  className={cn(
                    "absolute right-2 top-2 h-[7px] w-[7px] rounded-full",
                    now ? "border-[1.5px] border-[hsl(var(--wf-accent))]" : "bg-[hsl(var(--wf-accent))]",
                  )}
                />
                <span className="absolute inset-x-2 top-[31px] line-clamp-2 text-xs leading-[14px] text-foreground [overflow-wrap:anywhere]">
                  {node.label || node.id}
                </span>
              </>
            ) : board.width >= ICON_FROM ? (
              <Icon
                className="absolute inset-0 m-auto text-[color-mix(in_srgb,hsl(var(--wf-accent))_74%,hsl(var(--foreground)))]"
                style={{ width: board.width * 0.46, height: board.width * 0.46 }}
              />
            ) : null}
          </motion.div>
        );
      })}
    </div>
  );
}
