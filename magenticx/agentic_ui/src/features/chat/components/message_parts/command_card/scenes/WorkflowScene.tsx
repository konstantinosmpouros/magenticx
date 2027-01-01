/**
 * The workflow's scene: its steps are modules that land on a board and are
 * wired to each other, each in its kind's colour (`shared/lib/workflowKinds`),
 * with a signal passing through while it is built. Whole, it waits unlit for
 * the user's approval; on, it is a lit circuit. A step the agent tries on its
 * own lights up, then says with a tick or a cross how it went. A long or
 * branching workflow shows small modules, always all of them
 * (`lib/workflowBoard`): when one more step makes the board smaller, the
 * modules shrink to their new places and their names give way to icons.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import { animate, AnimatePresence, motion, useMotionValue, useReducedMotion, type Transition } from "framer-motion";
import { Check, X } from "lucide-react";

import type { WorkflowBuildBlock, WorkflowBuildGraph, WorkflowStepTestStatus } from "@/shared/lib/types";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { cn } from "@/shared/lib/utils";
import { kindMeta } from "@/shared/lib/workflowKinds";
import { workflowBoard } from "@/features/chat/lib/workflowBoard";
import { SCENE_HEIGHT } from "../CommandCard";
import { useCardOnScreen, useCardTransition } from "../cardMotion";

/** `building`: steps are added or checked; `whole`: nothing is missing and nothing runs; `on`: it is saved. */
export type WorkflowBoardState = "building" | "whole" | "on";

/** Steps added together land one after the other (s apart), and are all there soon however many. */
const LAND_EVERY = 0.12;
const LAND_WITHIN = 0.9;
/** The modules that are there making room for the next ones, which land after it. */
const MOVE: Transition = { duration: 0.34, ease: EASE_ENTER };
const ROOM_MADE = 0.22;
/** A module this small has no room for an icon: its colour says the kind. */
const ICON_FROM = 15;

/** A wire's turn in the signal (s), in `styles/cards.css`. */
const turn = (at: number, every: number) => ({ "--card-at": `${(at * every).toFixed(2)}s` }) as CSSProperties;

const EMPTY: WorkflowBuildGraph = { nodes: [], edges: [] };

/** The dot of a module: full once it stands, a ring while it is added or tried, a tick or a cross after its test. */
function StepDot({ named, width, now, test }: { named: boolean; width: number; now: boolean; test?: WorkflowStepTestStatus }) {
  const transition = useCardTransition();
  const result = test === "passed" || test === "failed" ? test : null;
  if (!named && !result) return null;
  const Mark = result === "failed" ? X : Check;
  const size = named ? 14 : Math.min(14, Math.max(9, width * 0.4));
  return (
    <AnimatePresence initial={false}>
      <motion.span
        key={result ?? "dot"}
        initial={{ opacity: 0, scale: 0.4 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.4 }}
        transition={transition({ duration: 0.22, ease: EASE_ENTER })}
        className={cn(
          "absolute grid place-items-center rounded-full",
          result === "passed" && "bg-success text-background",
          result === "failed" && "bg-destructive text-destructive-foreground",
          result && !named && "ring-2 ring-background",
        )}
        style={named ? { right: 6, top: 6, width: size, height: size } : { right: -size / 3, top: -size / 3, width: size, height: size }}
        data-testid={result ? "workflow-step-test" : undefined}
        data-result={result ?? undefined}
      >
        {result ? (
          <Mark strokeWidth={3.5} style={{ width: size * 0.68, height: size * 0.68 }} />
        ) : (
          <span
            className={cn(
              "h-[7px] w-[7px] rounded-full",
              now ? "border-[1.5px] border-[hsl(var(--wf-accent))]" : "bg-[hsl(var(--wf-accent))]",
            )}
          />
        )}
      </motion.span>
    </AnimatePresence>
  );
}

type ModuleProps = {
  node: WorkflowBuildGraph["nodes"][number];
  x: number;
  y: number;
  width: number;
  height: number;
  named: boolean;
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
 * One step on the board. It is drawn in its final size and moved and scaled to
 * it from where it was, so a board that grows never lays the page out again.
 */
function BoardModule({ node, x, y, width, height, named, lands, wait, now, wrong, test }: ModuleProps) {
  const transition = useCardTransition();
  const { accent, icon: Icon } = kindMeta(node.kind);
  const scaleX = useMotionValue(1);
  const scaleY = useMotionValue(1);
  const size = useRef({ width, height });
  useLayoutEffect(() => {
    const was = size.current;
    if (was.width === width && was.height === height) return;
    size.current = { width, height };
    scaleX.set((was.width * scaleX.get()) / width);
    scaleY.set((was.height * scaleY.get()) / height);
    animate(scaleX, 1, transition(MOVE));
    animate(scaleY, 1, transition(MOVE));
  }, [width, height, scaleX, scaleY, transition]);
  const testing = test === "running";
  const radius = Math.min(12, width / 3);
  return (
    <motion.div
      className="absolute left-0 top-0 origin-top-left"
      style={{ "--wf-accent": accent, width, height, scaleX, scaleY } as Record<string, unknown>}
      initial={false}
      animate={{ x, y }}
      transition={transition(MOVE)}
      data-testid="workflow-module"
      data-kind={node.kind}
      data-troubled={wrong || undefined}
      data-test={test}
    >
      <motion.div
        className={cn(
          "absolute inset-0 bg-card bg-[linear-gradient(hsl(var(--wf-accent)/0.13),hsl(var(--wf-accent)/0.13))] transition-shadow duration-200",
          wrong
            ? "shadow-[0_0_0_2px_hsl(var(--warning)),0_3px_10px_-4px_hsl(var(--scrim)/0.4)]"
            : now
              ? "shadow-[0_0_0_2px_hsl(var(--wf-accent)),0_3px_10px_-4px_hsl(var(--scrim)/0.4)]"
              : "shadow-[0_0_0_1px_hsl(var(--wf-accent)/0.42),0_3px_10px_-4px_hsl(var(--scrim)/0.4)]",
        )}
        style={{ borderRadius: radius }}
        initial={lands ? { opacity: 0, scale: 1.14 } : false}
        animate={{ opacity: 1, scale: 1 }}
        transition={transition({ type: "spring", stiffness: 520, damping: 26, delay: wait })}
      >
        {/* Its light while it is tried: a layer of its own, so only its opacity moves. */}
        <span
          className={cn(
            "absolute inset-0 transition-opacity duration-200",
            testing ? "opacity-100" : "opacity-0",
          )}
        >
          <span
            className={cn(
              "absolute inset-0 bg-[hsl(var(--wf-accent)/0.2)] shadow-[0_0_0_2px_hsl(var(--wf-accent)),0_0_18px_2px_hsl(var(--wf-accent)/0.6)]",
              testing && "card-loop card-glow",
            )}
            style={{ borderRadius: radius }}
          />
        </span>
        <AnimatePresence initial={false}>
          {named ? (
            <motion.span
              key="named"
              className="absolute inset-0"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, transition: transition({ duration: 0.2, delay: 0.14 }) }}
              exit={{ opacity: 0, transition: transition({ duration: 0.1 }) }}
            >
              <Icon className="absolute left-2 top-2 h-[18px] w-[18px] text-[color-mix(in_srgb,hsl(var(--wf-accent))_74%,hsl(var(--foreground)))]" />
              <span className="absolute inset-x-2 top-[31px] line-clamp-2 text-xs leading-[14px] text-foreground [overflow-wrap:anywhere]">
                {node.label || node.id}
              </span>
            </motion.span>
          ) : width >= ICON_FROM ? (
            <motion.span
              key="icon"
              className="absolute inset-0 grid place-items-center"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, transition: transition({ duration: 0.2, delay: 0.14 }) }}
              exit={{ opacity: 0, transition: transition({ duration: 0.1 }) }}
            >
              <Icon
                className="text-[color-mix(in_srgb,hsl(var(--wf-accent))_74%,hsl(var(--foreground)))]"
                style={{ width: width * 0.46, height: width * 0.46 }}
              />
            </motion.span>
          ) : null}
        </AnimatePresence>
        <StepDot named={named} width={width} now={now || testing} test={test} />
      </motion.div>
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
  const spec = graph ?? EMPTY;
  const building = state === "building";
  const board = useMemo(() => workflowBoard(spec, width, SCENE_HEIGHT), [spec, width]);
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

  return (
    <div className="absolute inset-0 bg-background bg-[radial-gradient(hsl(var(--muted-foreground)/0.24)_1px,transparent_1.2px)] [background-position:4px_4px] [background-size:16px_16px]">
      <AnimatePresence initial={false}>
        {board.wires.map((wire) => (
          <motion.div
            // A wire that runs elsewhere now gives way to the new one.
            key={`${wire.id} ${wire.path}`}
            className="absolute inset-0"
            style={{ "--wf-accent": kindMeta(nodes.get(wire.from)?.kind ?? "").accent } as Record<string, unknown>}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: transition({ duration: 0.25, delay: 0.1 + room }) }}
            exit={{ opacity: 0, transition: transition({ duration: 0.1 }) }}
          >
            <svg
              className={cn(
                "absolute inset-0 transition-[stroke,opacity] duration-300 motion-reduce:transition-none",
                state === "on" ? "stroke-[hsl(var(--wf-accent))] opacity-85" : "stroke-muted-foreground opacity-50",
              )}
              width={width}
              height={SCENE_HEIGHT}
              fill="none"
            >
              <path d={wire.path} strokeWidth="2" />
            </svg>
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
          </motion.div>
        ))}
        {building && board.next ? (
          <motion.span
            key={`next ${board.next.x} ${board.next.y}`}
            className="absolute rounded-xl border-[1.5px] border-dashed border-muted-foreground/45"
            style={{ left: board.next.x, top: board.next.y, width: board.width, height: board.height }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: transition({ duration: 0.25, delay: 0.1 }) }}
            exit={{ opacity: 0, transition: transition({ duration: 0.15 }) }}
          />
        ) : null}
      </AnimatePresence>
      {board.modules.map(({ id, x, y }, index) => (
        <BoardModule
          key={id}
          node={nodes.get(id)!}
          x={x}
          y={y}
          width={board.width}
          height={board.height}
          named={board.named}
          lands={building && !reduce}
          wait={index < before ? 0 : room + Math.min((index - before) * LAND_EVERY, LAND_WITHIN)}
          now={id === newest}
          wrong={troubled.has(id)}
          test={tests?.[id]}
        />
      ))}
    </div>
  );
}
