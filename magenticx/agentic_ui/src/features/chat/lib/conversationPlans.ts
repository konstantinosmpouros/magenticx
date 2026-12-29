import { i18n } from "@/shared/lib/i18n";
import {
  foldPlanEvents,
  planStepDurationMs,
  planStepKeys,
  type FoldedPlan,
} from "@/features/inference/planTiming";
import type { PlanSnapshot } from "@/features/inference/agui";
import type { MessageOut, PlanStepTiming, RunTimeline, WorkedGroupView } from "@/shared/lib/types";

// The plan panel (the conversation panel's Full plan): the checklist the deep agent keeps
// with `write_todos`, per answer on the branch the user sees.
//
//   Q5 · "Compare the three vendors…"   ← the latest plan, open on top
//     ✓ Collect the price lists      0:42
//     ● Normalise the currencies     now
//     ○ Draft the comparison
//   Earlier plans
//   Q2 · "Summarise the report"  5/5    ← answers without a plan are left out
//
// Pure, like the agent map (lib/agentMap): the answers' plans come in, the
// panel's model comes out. The live answer reads the active run's timeline;
// a settled answer's plan is read off its persisted events, once per log.

/**
 * How a step shows: done, being worked on now, left in progress by an answer
 * that has ended, or not started.
 */
export type PlanStepState = "done" | "active" | "stopped" | "pending";

export type PlanStep = {
  /** Stable across rewrites of the plan (its text), for list keys. */
  key: string;
  content: string;
  state: PlanStepState;
  /** How long it took, once done and both ends are known; else null. */
  durationMs: number | null;
};

export type PlanAnswer = {
  /** The answer's message id. */
  id: string;
  /** 1-based number of the question on the branch ("Q3"). */
  number: number;
  question: string;
  live: boolean;
  steps: PlanStep[];
  completed: number;
  total: number;
  /** The step being worked on now (live answers only), or -1. */
  activeIndex: number;
};

export type ConversationPlans = {
  /** Every answer that kept a plan, in conversation order. */
  answers: PlanAnswer[];
  /** The latest of them: the plan the button and the panel lead with. */
  current: PlanAnswer | null;
};

type PlanAnswerInput = {
  messageId: string;
  number: number;
  question: string;
  plan: FoldedPlan | null;
  /** Whether the run still streams into this answer. */
  live: boolean;
};

export const EMPTY_PLANS: ConversationPlans = { answers: [], current: null };

const oneLine = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ").trim();

/** One answer's plan as the panel shows it; null when it has no steps. */
export function buildPlanAnswer(input: PlanAnswerInput): PlanAnswer | null {
  const plan = input.plan?.plan;
  if (!plan?.items.length) return null;
  const keys = planStepKeys(plan);
  const timings: PlanStepTiming[] = input.plan?.timings ?? [];
  const steps = plan.items.map((item, index): PlanStep => {
    const state: PlanStepState =
      item.status === "completed"
        ? "done"
        : item.status === "in_progress"
          ? input.live
            ? "active"
            : "stopped"
          : "pending";
    return {
      key: keys[index],
      content: item.content,
      state,
      durationMs: state === "done" ? planStepDurationMs(timings[index]) : null,
    };
  });
  return {
    id: input.messageId,
    number: input.number,
    question: oneLine(input.question),
    live: input.live,
    steps,
    completed: steps.filter((step) => step.state === "done").length,
    total: steps.length,
    activeIndex: steps.findIndex((step) => step.state === "active"),
  };
}

// An answer is rebuilt only when its plan (or its live flag, number or
// question) changes: a settled answer's plan is read once and keeps its
// identity, so a long conversation rebuilds just the answer that streams.
const answerCache = new WeakMap<FoldedPlan, { key: string; answer: PlanAnswer | null }>();

/**
 * A plan's identity: its steps' texts, in order. An update to the same plan
 * changes only statuses (the agent's background tasks report, a wake-up ticks
 * a step); any other change — a step added, removed, reworded or moved — makes
 * it another plan.
 */
function planIdentity(answer: Pick<PlanAnswer, "steps">): string {
  return answer.steps.map((step) => oneLine(step.content).toLowerCase()).join("␞");
}

/**
 * `later` as an update of `earlier`, the same plan: it keeps the question that
 * started it (and its place in the list), takes the newer statuses, and keeps
 * a step's duration the newer answer could not time (it finished in an
 * earlier run).
 */
function asPlanUpdate(earlier: PlanAnswer, later: PlanAnswer): PlanAnswer {
  return {
    ...later,
    id: earlier.id,
    number: earlier.number,
    question: earlier.question,
    steps: later.steps.map((step, index) =>
      step.state === "done" && step.durationMs === null
        ? { ...step, durationMs: earlier.steps[index]?.durationMs ?? null }
        : step,
    ),
  };
}

/**
 * The conversation's plans. The same plan written again by a later answer (a
 * wake-up after background tasks, a turn that carries on the work) updates its
 * entry in place; a different plan gets an entry of its own, below. The plan
 * updated last is the current one.
 */
export function buildConversationPlans(inputs: PlanAnswerInput[]): ConversationPlans {
  const answers: PlanAnswer[] = [];
  const indexByIdentity = new Map<string, number>();
  let currentIndex = -1;
  for (const input of inputs) {
    if (!input.plan) continue;
    const key = `${input.messageId}|${input.number}|${input.live}|${input.question}`;
    const cached = answerCache.get(input.plan);
    const answer = cached && cached.key === key ? cached.answer : buildPlanAnswer(input);
    if (!cached || cached.key !== key) answerCache.set(input.plan, { key, answer });
    if (!answer) continue;
    const identity = planIdentity(answer);
    const at = indexByIdentity.get(identity);
    if (at === undefined) {
      indexByIdentity.set(identity, answers.length);
      answers.push(answer);
      currentIndex = answers.length - 1;
    } else {
      answers[at] = asPlanUpdate(answers[at], answer);
      currentIndex = at;
    }
  }
  return answers.length ? { answers, current: answers[currentIndex] } : EMPTY_PLANS;
}

// ------------------------------------------------------
// From the visible branch's messages to the builder's input
// ------------------------------------------------------

const foldCache = new WeakMap<object, FoldedPlan | null>();

/** A settled answer's plan, read off its event log once per log. */
export function foldAnswerPlan(message: MessageOut): FoldedPlan | null {
  const events = message.rawEvents;
  if (!Array.isArray(events) || !events.length) return null;
  if (foldCache.has(events)) return foldCache.get(events) ?? null;
  const folded = foldPlanEvents(events);
  foldCache.set(events, folded);
  return folded;
}

// The live timeline's plan, paired with its timings once per pair, so the
// answer cache above can key on it across renders of the same frame.
const liveCache = new WeakMap<PlanSnapshot, { timings: unknown; folded: FoldedPlan }>();

function timelinePlan(timeline: RunTimeline | null): FoldedPlan | null {
  const plan = timeline?.plan;
  if (!plan) return null;
  const timings = timeline.planTimings ?? [];
  const cached = liveCache.get(plan);
  if (cached && cached.timings === timings) return cached.folded;
  const folded = { plan, timings };
  liveCache.set(plan, { timings, folded });
  return folded;
}

/**
 * Pair each answer on the branch with the question before it. The live answer
 * (the active run's assistant message) takes the run's timeline.
 */
export function collectPlanAnswers(
  messages: MessageOut[],
  live: { messageId: string | null; timeline: RunTimeline | null },
  fold: (message: MessageOut) => FoldedPlan | null = foldAnswerPlan,
): PlanAnswerInput[] {
  const inputs: PlanAnswerInput[] = [];
  let number = 0;
  let question = "";
  for (const message of messages) {
    if (message.sender !== "ai") {
      // A background task's notice is not a question the user asked: the
      // wake-up answer after it carries on the question before it.
      if (message.kind === "task_notification") continue;
      number += 1;
      question = message.content ?? "";
      continue;
    }
    const isLive = Boolean(live.messageId && message.id === live.messageId && live.timeline);
    inputs.push({
      messageId: message.id,
      number: Math.max(number, 1),
      question,
      plan: isLive ? timelinePlan(live.timeline) : fold(message),
      live: isLive,
    });
  }
  return inputs;
}

/**
 * The plan of an answer that is still working, for the card under it: the one
 * its messages (the reply and its wake-ups) updated last. The whole answer is
 * live, so the step in progress stays so between two of its runs, while its
 * background tasks work.
 */
export function workingPlan(group: Pick<WorkedGroupView, "segments">): PlanAnswer | null {
  const inputs = group.segments.flatMap((segment): PlanAnswerInput[] =>
    segment.kind === "member"
      ? [{ messageId: segment.message.id, number: 1, question: "", plan: timelinePlan(segment.timeline), live: true }]
      : [],
  );
  return buildConversationPlans(inputs).current;
}

// ------------------------------------------------------
// Labels
// ------------------------------------------------------

/** "2 of 5 done", or "Done · 5 steps" once every step is. */
export function planProgressLabel(answer: Pick<PlanAnswer, "completed" | "total">): string {
  if (answer.total > 0 && answer.completed >= answer.total) {
    return i18n.t("chat:plan.progressDone", { count: answer.total });
  }
  return i18n.t("chat:plan.progress", { completed: answer.completed, total: answer.total });
}

const STATE_WORD_KEYS = {
  done: "chat:plan.state.done",
  active: "chat:plan.state.active",
  stopped: "chat:plan.state.stopped",
  pending: "chat:plan.state.pending",
} as const satisfies Record<PlanStepState, string>;

/** "Step 2 of 5, done in 0:12: Collect the prices" — a step's accessible name. */
export function planStepLabel(step: PlanStep, index: number, total: number): string {
  const took = step.state === "done" ? formatStepDuration(step.durationMs) : null;
  const parts = { number: index + 1, total, state: i18n.t(STATE_WORD_KEYS[step.state]), content: step.content };
  return took ? i18n.t("chat:plan.stepLabelTook", { ...parts, took }) : i18n.t("chat:plan.stepLabel", parts);
}

/** "0:12", "3:05", "1:02:05" — how long a step took. */
export function formatStepDuration(ms: number | null | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}
