/**
 * A schedule the agent creates or changes, as a card of the conversation: when
 * it runs in large, how often, and its next run. One card from the first word of
 * the call, through the user's yes, to the schedule that is on; a call that came
 * to nothing, and a schedule that was deleted, is one line.
 *
 * Once it is made the card says the schedule as it is now, from the same list
 * the sidebar shows, which the live frames change: a run that begins by itself,
 * waits, fails or ends shows here at that moment, and a card from last week never
 * says an old time. Until that list knows what the call did, the card says what
 * the call itself gave back. How it looks is `ScheduleCardParts.tsx`.
 */
import { CalendarClock } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { useSchedulesSince } from "@/features/automations/hooks/useSchedulesSince";
import { schedulePath } from "@/features/automations/lib/routes";
import { scheduleName } from "@/features/automations/lib/rows";
import { useNowUntil } from "@/features/chat/hooks/useNowUntil";
import { word } from "@/features/chat/lib/conversationTools";
import { askedArgs, askedShape, scheduleCallPhase } from "@/features/chat/lib/scheduleCall";
import { changedWords, firstRun, nextMidnight, scheduleFace, untilRun } from "@/features/chat/lib/scheduleFace";
import { askedTimes, CREATE_SCHEDULE_TOOL, parseMadeSchedule, scheduleWords } from "@/features/chat/lib/scheduleTools";
import { useBackgroundTasksContext } from "@/features/inference";
import type { TimelineToolExecution } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { CommandCardSurface } from "./command_card/CommandCard";
import { CommandCardEnded, CommandCardSwap } from "./command_card/CommandCardParts";
import { Collapse } from "../Collapse";
import {
  ScheduleActionsBar,
  ScheduleCardHead,
  ScheduleInstruction,
  ScheduleRunLine,
  ScheduleTimes,
} from "./ScheduleCardParts";

/** A change is saved this long before its call ends, at most. */
const SAVED_WITHIN_MS = 5_000;

/**
 * The schedule a call is about, as the person's list has it. Undefined where the
 * list does not know yet what the call did; `gone`: it is not in it any more.
 */
function useListedSchedule(tool: TimelineToolExecution, id: string, isOwn: boolean) {
  const schedules = useWorkspaceStore((s) => s.scheduledTasks);
  const made = parseMadeSchedule(tool.result);
  const listed = isOwn && id ? schedules?.find((one) => one.id === id) : undefined;
  const asked = made?.changed ? askedTimes(askedArgs(tool.argsText)) : "";
  // Both are the server's clock: a schedule last saved before this call is not yet what the call made of it.
  const older =
    Boolean(made?.changed) &&
    tool.endedAt !== undefined &&
    listed !== undefined &&
    listed.updatedAt.getTime() < tool.endedAt - SAVED_WITHIN_MS;
  const otherTimes = listed !== undefined && asked !== "" && scheduleWords(listed) !== asked;
  const known = useSchedulesSince(tool.id, made !== null, isOwn && (!listed || older || otherTimes));
  return {
    listed,
    task: made && !(older && !known) ? listed : undefined,
    gone: made !== null && isOwn && schedules !== null && known && !listed,
  };
}

/** `ended`: the answer is over, so nothing of the call can still come. */
export function ScheduleCard({ tool, ended }: { tool: TimelineToolExecution; ended: boolean }) {
  const { t } = useTranslation(["chat", "automations"]);
  const navigate = useNavigate();
  // A shared view has no tasks context: the schedule is not shared with the chat.
  const isOwn = useBackgroundTasksContext() !== null;
  const phase = scheduleCallPhase(tool, ended);
  const made = parseMadeSchedule(tool.result);
  const args = askedArgs(tool.argsText);
  const creates = tool.name === CREATE_SCHEDULE_TOOL;
  const id = made?.id ?? word(args, "id");
  const { listed, task, gone } = useListedSchedule(tool, id, isOwn);

  const asked = askedShape(args);
  const shape = task ?? asked ?? listed ?? null;
  const pauses = typeof args?.paused === "boolean" ? args.paused : listed?.status === "paused";
  const on = task ? task.status === "active" : made ? !made.paused : !pauses;
  /** When it runs next. Of a time that is only asked for, when it would. */
  const nextRun = (now: Date): Date | null => {
    if (!on) return null;
    if (task) return task.nextRunAt ?? null;
    if (made) return made.nextRunAt;
    return asked ? firstRun(asked, now) : (listed?.nextRunAt ?? null);
  };
  const now = useNowUntil((at) => {
    const next = nextRun(at);
    // The days it names ("Today") are others at midnight.
    return Math.min((next && untilRun(next, at).changesAt) ?? Infinity, nextMidnight(at));
  });
  const next = nextRun(now);

  const title = task
    ? scheduleName(task)
    : made?.title ||
      word(args, "new_title") ||
      word(args, "title") ||
      (listed ? scheduleName(listed) : t(creates ? "scheduleCard.newSchedule" : "scheduleCard.schedule"));
  const end = gone
    ? t("scheduleTools.deleted")
    : phase === "declined" || phase === "unfinished"
      ? `${t(`workCard.${phase}`)} ${t(creates ? "workCard.nothingSaved" : "scheduleCard.unchanged")}`
      : null;
  if (end) {
    return (
      <CommandCardSwap name="ended">
        <CommandCardEnded icon={CalendarClock} title={title} line={end} aria-label={title} data-testid="schedule-card" />
      </CommandCardSwap>
    );
  }

  const face = shape && scheduleFace(shape, next, now);
  const held = !made && asked && listed ? scheduleFace(listed, listed.nextRunAt ?? null, now) : null;
  const instruction = word(args, "instruction") || listed?.prompt || "";
  const open = () => navigate(schedulePath(id));
  return (
    <CommandCardSwap name="schedule">
      <CommandCardSurface
        aria-label={title}
        data-testid="schedule-card"
        entrance={phase === "preparing"}
        press={made && isOwn ? { label: t("scheduleCard.open", { name: title }), onPress: open } : null}
      >
        <ScheduleCardHead
          title={title}
          phase={phase}
          status={isOwn ? (task ?? (made ? { status: made.paused ? "paused" : "active", isWaiting: false } : null)) : null}
        />
        <ScheduleTimes
          face={face && held ? { ...face, words: changedWords(face, held) } : face}
          on={on}
          now={now}
          next={next}
          // An interval counts from the user's yes: there is no moment to name before it.
          every={!made && asked?.scheduleKind === "interval" ? Number(asked.scheduleSpec?.interval_seconds) : null}
          first={!made && creates}
          lastRunAt={task?.lastRunAt ?? null}
          shared={!isOwn}
        />
        <Collapse open={!made}>
          <ScheduleInstruction
            text={instruction}
            writing={phase === "preparing" && tool.state === "input-streaming" && (creates || Boolean(word(args, "instruction")))}
          />
        </Collapse>
        {task ? <ScheduleRunLine task={task} now={now} /> : null}
        <Collapse open={made !== null && isOwn}>
          <ScheduleActionsBar task={task ?? null} />
        </Collapse>
      </CommandCardSurface>
    </CommandCardSwap>
  );
}
