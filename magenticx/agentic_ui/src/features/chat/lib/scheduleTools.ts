/**
 * The agent's tools for the user's schedules: what a call asks, in words, for
 * its approval card and its step alike, and what it gave back
 * (`harness/tools/schedules/tool.py`). A time is always said in plain words,
 * never as a cron expression. Pure.
 */
import { scheduleEnd } from "@/features/automations/lib/rows";
import { foreignTimezone } from "@/features/automations/lib/schedule";
import { formatRunDay } from "@/features/automations/lib/timing";
import { APPROVAL_MODE_HINTS, APPROVAL_MODE_SHORT_LABELS, APPROVAL_MODES } from "@/shared/lib/consts";
import { i18n } from "@/shared/lib/i18n";
import {
  browserTimezone,
  describeSchedule,
  formatRunTime,
  humanizeCron,
  isValidTimeZone,
  nextCronRuns,
  zonedToUtc,
} from "@/shared/lib/schedule";
import type { ScheduleShape } from "@/shared/lib/types";

import { quotedTitle, records, resultRecord, word } from "./conversationTools";

export const LIST_SCHEDULES_TOOL = "list_schedules";
export const CREATE_SCHEDULE_TOOL = "create_schedule";
export const UPDATE_SCHEDULE_TOOL = "update_schedule";
export const DELETE_SCHEDULE_TOOL = "delete_schedule";

type Args = Record<string, unknown>;

const DAY_MS = 86_400_000;
/** Said on the card only above this: every run spends. */
const MANY_RUNS_A_DAY = 24;

/** Words with the zone they are read in, when one is given. */
export const inZone = (summary: string, timezone: string | null): string =>
  timezone ? i18n.t("common:schedule.withTimezone", { summary, timezone }) : summary;

/** A schedule's times in words, with their zone when it is not the reader's; "At set times" where no short words say them. */
export function scheduleWords(schedule: ScheduleShape): string {
  const words =
    schedule.scheduleKind === "cron"
      ? (humanizeCron(String(schedule.scheduleSpec?.cron_expr ?? "")) ?? i18n.t("chat:scheduleTools.setTimes"))
      : describeSchedule(schedule);
  return inZone(words, foreignTimezone({ scheduleKind: schedule.scheduleKind, timezone: schedule.timezone ?? null }));
}

type When = { words: string; runs: Date[]; aDay: number; timezone: string | null };

/** The `when` of a call: its words, its next three runs, how many a day has, and the zone it is read in. */
function readWhen(args: Args | null, now: Date): When | null {
  const when = args?.when && typeof args.when === "object" ? (args.when as Args) : null;
  const timezone = word(when, "timezone") || null;
  const cron = word(when, "cron");
  const once = word(when, "once");
  if (cron) {
    const ahead = nextCronRuns(cron, timezone ?? "UTC", DAY_MS / 300_000, now);
    return {
      words: scheduleWords({ scheduleKind: "cron", scheduleSpec: { cron_expr: cron }, timezone }),
      runs: ahead.slice(0, 3),
      aDay: ahead.filter((run) => run.getTime() - now.getTime() <= DAY_MS).length,
      timezone,
    };
  }
  if (once) {
    // The clock time of its own zone, said as it is there.
    const words = i18n.t("common:schedule.onceOn", { when: formatRunTime(new Date(once), now) });
    return { words: inZone(words, foreignTimezone({ scheduleKind: "cron", timezone })), runs: [], aDay: 1, timezone };
  }
  const minutes = when?.every_minutes;
  if (typeof minutes !== "number" || !(minutes > 0)) return null;
  return {
    words: describeSchedule({ scheduleKind: "interval", scheduleSpec: { interval_seconds: minutes * 60 } }),
    runs: [1, 2, 3].map((n) => new Date(now.getTime() + n * minutes * 60_000)),
    aDay: Math.floor(1440 / minutes),
    timezone: null,
  };
}

/** When a call's schedule runs, in words; "" when it does not say. */
export const askedTimes = (args: Args | null): string => readWhen(args, new Date())?.words ?? "";

/** The facts under the ask: its times, and how many runs a day has when they are many. */
export function scheduleFacts(args: Args | null): string[] {
  const when = readWhen(args, new Date());
  if (!when) return [];
  return [when.words, ...(when.aDay > MANY_RUNS_A_DAY ? [i18n.t("chat:scheduleTools.perDay", { count: when.aDay })] : [])];
}

const lowerFirst = (text: string) => text.charAt(0).toLocaleLowerCase() + text.slice(1);

/** A day given as YYYY-MM-DD, as that day here. */
const dayOf = (text: string): Date | null => {
  const [year, month, day] = text.split("-").map(Number);
  return year && month && day ? new Date(year, month - 1, day) : null;
};

/** A change that only pauses, or only lets it run again, is asked as that. */
const onlyPauses = (args: Args | null): boolean =>
  typeof args?.paused === "boolean" &&
  Object.entries(args).every(
    ([key, value]) => ["id", "title", "paused"].includes(key) || value === null || (key === "no_end" && value === false),
  );

/**
 * What a create or a change sets, label by value. A create says everything the
 * schedule will have, also what the call left to its default; a change only
 * what it changes.
 */
export function scheduleFields(tool: string, args: Args): { label: string; value: string }[] {
  const now = new Date();
  const creates = tool === CREATE_SCHEDULE_TOOL;
  const when = readWhen(args, now);
  /** The argument, or for a create its default. */
  const given = <T,>(key: string, fallback: T): unknown => args[key] ?? (creates ? fallback : undefined);
  const fields: { label: string; value: string }[] = [];
  const add = (label: string, value: string | null) => {
    if (value) fields.push({ label, value });
  };

  add(i18n.t("chat:scheduleTools.newName"), word(args, "new_title"));
  if (when?.runs.length) {
    const runs = when.runs.map((run) => formatRunDay(run, now)).join(" · ");
    // They are in the reader's own time, whatever zone the schedule keeps.
    const elsewhere = foreignTimezone({ scheduleKind: "cron", timezone: when.timezone });
    add(i18n.t("chat:scheduleTools.nextRuns"), inZone(runs, elsewhere && browserTimezone()));
  }
  add(i18n.t("automations:timing.timezone"), when?.timezone ?? null);
  if (typeof args.paused === "boolean" && !onlyPauses(args)) {
    add(i18n.t("chat:scheduleTools.state"), i18n.t(args.paused ? "automations:status.paused" : "automations:status.active"));
  }
  add(i18n.t("automations:form.agent"), word(args, "agent") || (creates ? i18n.t("chat:scheduleTools.hereAgent") : null));
  const oneChat = given("one_chat", false);
  if (typeof oneChat === "boolean") {
    add(i18n.t("automations:form.steps.results"), i18n.t(oneChat ? "automations:target.bound" : "automations:target.fresh"));
  }
  const mode = APPROVAL_MODES.find((one) => one === given("approvals", "ask_changes"));
  if (mode) {
    add(
      i18n.t("automations:form.steps.approvals"),
      i18n.t("automations:schedule.approvalMode", {
        mode: APPROVAL_MODE_SHORT_LABELS[mode],
        hint: lowerFirst(APPROVAL_MODE_HINTS[mode]),
      }),
    );
  }
  const notify = given("notify", true);
  if (typeof notify === "boolean") {
    add(i18n.t("automations:form.notifyMe"), i18n.t(notify ? "automations:schedule.on" : "automations:schedule.off"));
  }
  const end = scheduleEnd({
    maxRuns: typeof args.ends_after_runs === "number" ? args.ends_after_runs : null,
    expiresAt: dayOf(word(args, "ends_on")),
  });
  add(i18n.t("chat:scheduleTools.ends"), end ?? (creates || args.no_end === true ? i18n.t("chat:scheduleTools.noEnd") : null));
  add(i18n.t("automations:form.instruction"), word(args, "instruction"));
  return fields;
}

/** The schedules a delete names. */
export const namedSchedules = (args: Args | null): { id: string; title: string }[] =>
  records(args?.schedules).map((item) => ({ id: word(item, "id"), title: word(item, "title") }));

/** A call as one ask: the verb, and the schedule it is about. */
export function scheduleAsk(tool: string, args: Args | null): { verb: string; subject?: string } {
  const subject = word(args, "title") || undefined;
  switch (tool) {
    case CREATE_SCHEDULE_TOOL:
      return { verb: i18n.t("chat:scheduleTools.create"), subject };
    case UPDATE_SCHEDULE_TOOL:
      if (!onlyPauses(args)) return { verb: i18n.t("chat:scheduleTools.change"), subject };
      return { verb: i18n.t(args?.paused ? "chat:scheduleTools.pause" : "chat:scheduleTools.resume"), subject };
    case DELETE_SCHEDULE_TOOL: {
      const named = namedSchedules(args);
      return named.length === 1
        ? { verb: i18n.t("chat:scheduleTools.delete"), subject: named[0].title }
        : { verb: i18n.t("chat:scheduleTools.deleteMany", { count: named.length }) };
    }
    default:
      return { verb: i18n.t("chat:scheduleTools.list") };
  }
}

/** The ask on one line, for a step's title; null while the call names nothing yet. */
export function scheduleToolTitle(tool: string, args: Args | null): string | null {
  const { verb, subject } = scheduleAsk(tool, args);
  if (subject) return `${verb} ${quotedTitle(subject)}`;
  return tool === LIST_SCHEDULES_TOOL || namedSchedules(args).length ? verb : null;
}

/** A moment as the tools say it ("Monday 2027-01-04 08:00"), in the zone they name beside it. */
function saidMoment(text: unknown, timezone: string): Date | null {
  const match = typeof text === "string" ? /(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)$/.exec(text) : null;
  if (!match || !isValidTimeZone(timezone)) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  return zonedToUtc(year, month, day, hour, minute, timezone);
}

export type MadeSchedule = {
  id: string;
  title: string;
  /** An existing one was changed. */
  changed: boolean;
  paused: boolean;
  /** When it ran next, as the call left it. */
  nextRunAt: Date | null;
};

/** The schedule a call created or changed, as the call left it; null for anything else. */
export function parseMadeSchedule(result: string | undefined): MadeSchedule | null {
  const record = resultRecord(result);
  const id = word(record, "id");
  if ((record?.status !== "created" && record?.status !== "updated") || !id) return null;
  const runs = Array.isArray(record.next_runs) ? record.next_runs : [];
  return {
    id,
    title: word(record, "title"),
    changed: record.status === "updated",
    paused: record.state === "paused",
    nextRunAt: saidMoment(runs[0], word(record, "time_zone")),
  };
}

/** What a delete did, and what it left alone and why; null for anything else. */
export function parseDeletedSchedules(result: string | undefined) {
  const record = resultRecord(result);
  if (record?.status !== "deleted" && record?.status !== "nothing_changed") return null;
  const row = (item: Args) => ({ id: word(item, "id"), title: word(item, "title") });
  return {
    done: records(record.done).map(row),
    skipped: records(record.skipped).map((item) => ({ ...row(item), reason: word(item, "reason") })),
  };
}

/** The ids of the schedules a call made, changed or deleted. */
export const touchedSchedules = (result: string | undefined): string[] =>
  (parseDeletedSchedules(result)?.done ?? [parseMadeSchedule(result)]).flatMap((row) => (row ? [row.id] : []));

const LIST_LINE = /^- (\S+) \| (.*) \| [^|]* \| [^|]*$/;

/** `list_schedules`'s text: each schedule's id and title; null for anything else. */
export function parseScheduleList(result: string | undefined): { id: string; title: string }[] | null {
  const text = result?.trim() ?? "";
  if (text.startsWith("The user has no schedules.")) return [];
  if (!text.startsWith("Schedules. id |")) return null;
  // Only its first part: a schedule's instruction may follow, written by anyone.
  return text.split("\n\n")[0].split("\n").flatMap((line) => {
    const match = LIST_LINE.exec(line);
    return match ? [{ id: match[1], title: match[2] }] : [];
  });
}
