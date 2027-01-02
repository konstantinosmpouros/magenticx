/**
 * The workflow's scene: each step a tile with its kind's icon, or its
 * connector's own logo, its name under it and the one thing it works with
 * (`lib/workflowStepFact`), wired to the next with a small port at each end.
 * Steps land on the board as they are added, and a signal passes through the
 * wires while it is built. Whole, it waits unlit for the user's approval; on, its
 * wires are lit. A step the agent tries on its own lights up, then says with a
 * tick or a cross how it went. A workflow too long or too branched for its words
 * shows the tiles alone, always all of them (`lib/workflowBoard`): the card's
 * line names the step at work, and the details have them all by name.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import { animate, AnimatePresence, motion, useMotionValue, useReducedMotion, type Transition } from "framer-motion";
import { Check, X } from "lucide-react";

import type { WorkflowBuildBlock, WorkflowBuildGraph, WorkflowStepTestStatus } from "@/shared/lib/types";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { cn } from "@/shared/lib/utils";
import { kindMeta } from "@/shared/lib/workflowKinds";
import { useMcpToolOriginOf } from "@/features/chat/lib/mcpToolOriginContext";
import { workflowBoard, type WorkflowBoard } from "@/features/chat/lib/workflowBoard";
import { stepFact, type StepFact } from "@/features/chat/lib/workflowStepFact";
import { ServerMark } from "../../tool_views/ServerMark";
import { useCardOnScreen, useCardTransition } from "../cardMotion";

/** `building`: steps are added or checked; `whole`: nothing is missing and nothing runs; `on`: it is saved. */
export type WorkflowBoardState = "building" | "whole" | "on";

/** The board's height (px). */
export const BOARD_HEIGHT = 176;

/** Steps added together land one after the other (s apart), and are all there soon however many. */
const LAND_EVERY = 0.12;
const LAND_WITHIN = 0.9;
/** The tiles that are there making room for the next ones, which land after it. */
const MOVE: Transition = { duration: 0.34, ease: EASE_ENTER };
const ROOM_MADE = 0.22;
/** A tile this small has no room for an icon: its colour says the kind. */
const ICON_FROM = 15;
const PORT_R = 2.75;

/** A wire's turn in the signal (s), in `styles/cards.css`. */
const turn = (at: number, every: number) => ({ "--card-at": `${(at * every).toFixed(2)}s` }) as CSSProperties;

const EMPTY: WorkflowBuildGraph = { nodes: [], edges: [] };

/** How the agent's test of a step went, at the tile's corner: a shape, not only a colour. */
function TestMark({ size, test }: { size: number; test?: WorkflowStepTestStatus }) {
  const transition = useCardTransition();
  const result = test === "passed" || test === "failed" ? test : null;
  const Mark = result === "failed" ? X : Check;
  const edge = Math.min(16, Math.max(9, size * 0.4));
  return (
    <AnimatePresence initial={false}>
      {result ? (
        <motion.span
          key={result}
          initial={{ opacity: 0, scale: 0.4 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.4 }}
          transition={transition({ duration: 0.22, ease: EASE_ENTER })}
          className={cn(
            "absolute grid place-items-center rounded-full ring-2 ring-background",
            result === "passed" ? "bg-success text-background" : "bg-destructive text-destructive-foreground",
          )}
          style={{ right: -edge / 3, top: -edge / 3, width: edge, height: edge }}
          data-testid="workflow-step-test"
          data-result={result}
        >
          <Mark strokeWidth={3.5} style={{ width: edge * 0.66, height: edge * 0.66 }} />
        </motion.span>
      ) : null}
    </AnimatePresence>
  );
}

type BoardStepProps = {
  node: WorkflowBuildGraph["nodes"][number];
  fact: StepFact;
  x: number;
  y: number;
  size: number;
  caption: WorkflowBoard["caption"];
  /** It lands on the board, `wait` seconds from now; else it is simply there. */
  lands: boolean;
  wait: number;
  /** The newest step, while steps are added. */
  now: boolean;
  /** Something in it is left to fix. */
  wrong: boolean;
  test?: WorkflowStepTestStatus;
};

/**
 * One step on the board. Its tile is drawn in its final size and moved and
 * scaled to it from where it was, so a board that grows never lays the page out
 * again.
 */
function BoardStep({ node, fact, x, y, size, caption, lands, wait, now, wrong, test }: BoardStepProps) {
  const transition = useCardTransition();
  const { accent, icon: Icon } = kindMeta(node.kind);
  const scale = useMotionValue(1);
  const drawn = useRef(size);
  useLayoutEffect(() => {
    if (drawn.current === size) return;
    scale.set((drawn.current * scale.get()) / size);
    drawn.current = size;
    animate(scale, 1, transition(MOVE));
  }, [size, scale, transition]);
  const testing = test === "running";
  const radius = size * 0.28;
  return (
    <motion.div
      className="absolute left-0 top-0"
      style={{ "--wf-accent": accent, width: size, height: size } as Record<string, unknown>}
      initial={false}
      animate={{ x, y }}
      transition={transition(MOVE)}
      data-testid="workflow-module"
      data-kind={node.kind}
      data-troubled={wrong || undefined}
      data-test={test}
    >
      <motion.div className="absolute inset-0 origin-top-left" style={{ scale }}>
        <motion.div
          className={cn(
            "absolute inset-0 grid place-items-center bg-card transition-shadow duration-200",
            wrong
              ? "shadow-[0_0_0_2px_hsl(var(--warning)),0_4px_10px_-5px_hsl(var(--scrim)/0.45)]"
              : test === "failed"
                ? "shadow-[0_0_0_1.5px_hsl(var(--destructive)),0_4px_10px_-5px_hsl(var(--scrim)/0.45)]"
                : now || testing
                  ? "shadow-[0_0_0_1.5px_hsl(var(--wf-accent)),0_4px_10px_-5px_hsl(var(--scrim)/0.45)]"
                  : "shadow-[0_0_0_1px_hsl(var(--foreground)/0.16),0_4px_10px_-5px_hsl(var(--scrim)/0.45)]",
          )}
          style={{ borderRadius: radius }}
          initial={lands ? { opacity: 0, scale: 1.14 } : false}
          animate={{ opacity: 1, scale: 1 }}
          transition={transition({ type: "spring", stiffness: 520, damping: 26, delay: wait })}
        >
          <span
            className={cn("absolute inset-0", size < ICON_FROM ? "bg-[hsl(var(--wf-accent)/0.5)]" : "bg-[hsl(var(--wf-accent)/0.09)]")}
            style={{ borderRadius: radius }}
          />
          {/* Its light while it is tried: a layer of its own, so only its opacity moves. */}
          <span className={cn("absolute inset-0 transition-opacity duration-200", testing ? "opacity-100" : "opacity-0")}>
            <span
              className={cn(
                "absolute inset-0 bg-[hsl(var(--wf-accent)/0.16)] shadow-[0_0_16px_2px_hsl(var(--wf-accent)/0.55)]",
                testing && "card-loop card-glow",
              )}
              style={{ borderRadius: radius }}
            />
          </span>
          {fact.mark ? (
            <span className="relative grid [&>span]:size-full" style={{ width: size * 0.56, height: size * 0.56 }}>
              <ServerMark logo={fact.mark.logo} site={fact.mark.site} />
            </span>
          ) : size >= ICON_FROM ? (
            <Icon
              className="relative text-[color-mix(in_srgb,hsl(var(--wf-accent))_74%,hsl(var(--foreground)))]"
              strokeWidth={1.9}
              style={{ width: size * 0.48, height: size * 0.48 }}
            />
          ) : null}
        </motion.div>
        <TestMark size={size} test={test} />
      </motion.div>
      <AnimatePresence initial={false}>
        {caption ? (
          <motion.span
            key={caption.lines}
            className={cn(
              "absolute flex flex-col overflow-hidden text-center [hyphens:auto] [overflow-wrap:break-word]",
              caption.lines > 2 ? "text-[13px] leading-4" : "text-xs leading-[15px]",
            )}
            // Whole lines only: where the name takes them all, the fact under it is left out, never cut.
            style={{
              width: caption.width,
              left: (size - caption.width) / 2,
              top: size + (caption.lines > 2 ? 8 : 5),
              maxHeight: caption.lines * (caption.lines > 2 ? 16 : 15),
            }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: transition({ duration: 0.2, delay: 0.1 + wait }) }}
            exit={{ opacity: 0, transition: transition({ duration: 0.1 }) }}
          >
            <span className="line-clamp-2 shrink-0 font-medium text-foreground">{node.label || node.id}</span>
            <span
              className={cn(
                "shrink-0 text-xs text-muted-foreground",
                caption.lines > 2 ? "line-clamp-2 leading-4" : "truncate leading-[15px]",
              )}
              data-testid="workflow-step-fact"
            >
              {fact.text}
            </span>
          </motion.span>
        ) : null}
      </AnimatePresence>
    </motion.div>
  );
}

export function WorkflowScene({
  width,
  graph,
  state,
  adding,
  tests,
  troubled,
}: {
  width: number;
  graph: WorkflowBuildGraph | null;
  state: WorkflowBoardState;
  /** A step is being added now: the newest is marked, and the next one's place is kept. */
  adding: boolean;
  tests?: WorkflowBuildBlock["tests"];
  /** The steps with something left to fix. */
  troubled: ReadonlySet<string>;
}) {
  const reduce = useReducedMotion() ?? false;
  const onScreen = useCardOnScreen();
  const transition = useCardTransition();
  const originOf = useMcpToolOriginOf();
  const spec = graph ?? EMPTY;
  const building = state === "building";
  const board = useMemo(() => workflowBoard(spec, width, BOARD_HEIGHT), [spec, width]);
  const nodes = useMemo(() => new Map(spec.nodes.map((node) => [node.id, node])), [spec]);

  // The board before this change: the steps after its own land in turn, once those that were there made room.
  const last = useRef<typeof board | null>(null);
  const was = last.current;
  useEffect(() => {
    last.current = board;
  }, [board]);
  const before = was?.modules.length ?? 0;
  const moved = Boolean(was?.modules.some((one) => board.modules.some((next) => next.id === one.id && (next.x !== one.x || next.y !== one.y))));
  const room = moved ? ROOM_MADE : 0;
  // The signal passes once when it goes on in front of the reader, never in an answer read later.
  const sawBefore = useRef(state !== "on");
  const newest = adding ? spec.nodes[spec.nodes.length - 1]?.id : undefined;
  const signal = building ? "card-signal" : state === "on" && sawBefore.current ? "card-signal-once" : null;
  const lit = state === "on";
  const drawing = { width, height: BOARD_HEIGHT, fill: "none" };

  return (
    <div className="absolute inset-0">
      <AnimatePresence initial={false}>
        {board.wires.map((wire) => (
          <motion.div
            // A wire that runs elsewhere now gives way to the new one.
            key={`${wire.id} ${wire.path}`}
            className="absolute inset-0"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: transition({ duration: 0.25, delay: 0.1 + room }) }}
            exit={{ opacity: 0, transition: transition({ duration: 0.1 }) }}
          >
            <svg
              {...drawing}
              className={cn(
                "absolute inset-0 transition-[stroke] duration-300 motion-reduce:transition-none",
                lit ? "stroke-primary" : "stroke-[hsl(var(--muted-foreground)/0.55)]",
              )}
            >
              <path d={wire.path} strokeWidth="1.5" />
            </svg>
            {signal && onScreen && !reduce ? (
              // A drawing of its own, so that only its opacity moves and nothing is painted again.
              <svg key={signal} {...drawing} className={cn("card-loop absolute inset-0 stroke-primary", signal)} style={turn(wire.turn, building ? 0.22 : 0.14)}>
                <path d={wire.path} strokeWidth={building ? 2.5 : 4} strokeLinecap="round" />
              </svg>
            ) : null}
          </motion.div>
        ))}
        {building && board.next ? (
          <motion.span
            key={`next ${board.next.x} ${board.next.y}`}
            className="absolute rounded-[11px] border-[1.5px] border-dashed border-muted-foreground/45"
            style={{ left: board.next.x, top: board.next.y, width: board.size, height: board.size }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: transition({ duration: 0.25, delay: 0.1 }) }}
            exit={{ opacity: 0, transition: transition({ duration: 0.15 }) }}
          />
        ) : null}
      </AnimatePresence>
      {board.modules.map(({ id, x, y }, index) => (
        <BoardStep
          key={id}
          node={nodes.get(id)!}
          fact={stepFact(nodes.get(id)!, originOf)}
          x={x}
          y={y}
          size={board.size}
          caption={board.caption}
          lands={building && !reduce}
          wait={index < before ? 0 : room + Math.min((index - before) * LAND_EVERY, LAND_WITHIN)}
          now={id === newest}
          wrong={troubled.has(id)}
          test={tests?.[id]}
        />
      ))}
      {/* The ports sit on the tiles' edges, so they are drawn over them. */}
      {board.size >= ICON_FROM ? (
        <AnimatePresence initial={false}>
          {board.wires.map((wire) => (
            <motion.svg
              key={`${wire.id} ${wire.path}`}
              {...drawing}
              className={cn("absolute inset-0 fill-background", lit ? "stroke-primary" : "stroke-muted-foreground")}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, transition: transition({ duration: 0.25, delay: 0.1 + room }) }}
              exit={{ opacity: 0, transition: transition({ duration: 0.1 }) }}
            >
              {wire.ports.map(({ x, y }, end) => (
                <circle key={end} cx={x} cy={y} r={PORT_R} strokeWidth="1.5" />
              ))}
            </motion.svg>
          ))}
        </AnimatePresence>
      ) : null}
    </div>
  );
}
