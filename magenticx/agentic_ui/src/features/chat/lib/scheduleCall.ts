/**
 * A call that creates or changes a schedule, as its card reads it
 * (`message_parts/ScheduleCard.tsx`): what it asks, from the moment it is being
 * written, and how it stands. Pure.
 */
import { partialToolArgs } from "@/shared/lib/partialToolArgs";
import { isValidTimeZone, zonedToUtc } from "@/shared/lib/schedule";
import type { ScheduleShape, TimelineToolExecution } from "@/shared/lib/types";

import { word } from "./conversationTools";
import { CREATE_SCHEDULE_TOOL, parseMadeSchedule, UPDATE_SCHEDULE_TOOL } from "./scheduleTools";
import { stepFailed } from "./toolOutcome";
import { asToolArgs, parseToolArgs, type ToolArgs } from "./toolPresentation";

/**
 * A step whose place the card takes. One that failed stays a step of its
 * thinking block: nothing came of it, and the block says why.
 */
export const isScheduleCall = (tool: TimelineToolExecution): boolean =>
  (tool.name === CREATE_SCHEDULE_TOOL || tool.name === UPDATE_SCHEDULE_TOOL) &&
  (tool.approval?.status === "rejected" ||
    (tool.state !== "output-error" && !stepFailed(tool) && (!tool.result || parseMadeSchedule(tool.result) !== null)));

/**
 * `preparing`: the call is being written; `approving`: it waits for the user;
 * `saving`: they said yes; `made`: it went through; `declined`: they said no;
 * `unfinished`: the answer ended before it came to anything.
 */
export type ScheduleCallPhase = "preparing" | "approving" | "saving" | "made" | "declined" | "unfinished";

/** `ended`: the answer is over, so nothing of it can still come. */
export function scheduleCallPhase(tool: TimelineToolExecution, ended: boolean): ScheduleCallPhase {
  if (tool.approval?.status === "rejected") return "declined";
  if (parseMadeSchedule(tool.result)) return "made";
  if (ended) return "unfinished";
  if (!tool.approval) return "preparing";
  return tool.approval.status === "pending" ? "approving" : "saving";
}

/**
 * What the call asks, also while it is being written: its texts as far as they
 * go, and its schedule (`id`) and time (`when`) once they are whole. Anything else is
 * known only at the end.
 */
export function askedArgs(argsText: string): ToolArgs | null {
  const whole = asToolArgs(parseToolArgs(argsText));
  if (whole) return whole;
  const { values, closed } = partialToolArgs(argsText);
  const at = ["cron", "once"].find((key) => closed.has(key));
  const { title, new_title, instruction, timezone } = values;
  return {
    ...(closed.has("id") ? { id: values.id } : {}),
    title,
    new_title,
    instruction,
    ...(at && closed.has("timezone") ? { when: { [at]: values[at], timezone } } : {}),
  };
}

const ONCE = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/;

/** When it asks to run, as a schedule keeps it; null while it does not say, or says what cannot be read here. */
export function askedShape(args: ToolArgs | null): ScheduleShape | null {
  const when = asToolArgs(args?.when);
  const minutes = when?.every_minutes;
  if (typeof minutes === "number" && minutes > 0) {
    return { scheduleKind: "interval", scheduleSpec: { interval_seconds: minutes * 60 } };
  }
  const timezone = word(when, "timezone");
  if (!isValidTimeZone(timezone)) return null;
  const cron = word(when, "cron");
  if (cron) return { scheduleKind: "cron", scheduleSpec: { cron_expr: cron }, timezone };
  const once = ONCE.exec(word(when, "once"));
  if (!once) return null;
  const [year, month, day, hour, minute] = once.slice(1).map(Number);
  const runAt = zonedToUtc(year, month, day, hour, minute, timezone);
  return { scheduleKind: "one_off", scheduleSpec: { run_at: runAt.toISOString() }, timezone };
}
