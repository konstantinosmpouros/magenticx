/**
 * Answer groups: the assistant messages that together answer one user turn.
 *
 * An orchestrator that starts background tasks answers in several runs: its
 * first reply, then one more reply each time a task finishes (the wake-up,
 * parented on a hidden `task_notification` row). In the database every run
 * stays its own message, because retry, resume, fork and per-run usage all hang
 * off it. On screen they read as one answer, so the chat shows a single action
 * bar for the whole group, on its last message, and points its actions at the
 * right member:
 *
 * - Try again → the group's FIRST message, so the whole answer is regenerated
 *   from the user's message (retrying a later member would only redo the part
 *   after the previous task finished).
 * - Fork → the LAST message, so the fork keeps every part of the answer.
 * - Copy → the text of every member, in order, with citation markers turned
 *   into one numbered reference list for the whole answer (plan 42).
 */
import type {
  CitationSourceMap,
  MessageOut,
  WorkedGroupItem,
  WorkedGroupLayout,
} from "@/shared/lib/types";
import { citationsToPlainText } from "./citationText";

export type AnswerGroup = {
  /** The first assistant message: what "Try again" regenerates. */
  head: MessageOut;
  /** Every assistant message in the group, in display order. */
  members: MessageOut[];
};

export type AnswerGroupPlace = {
  group: AnswerGroup;
  /** True for the group's last message, the one that carries the action bar. */
  isTail: boolean;
};

/**
 * Map each assistant message of the displayed path to its group.
 *
 * Consecutive assistant messages belong together when nothing but task
 * notices sits between them; any real user message starts a new turn.
 */
export function groupAnswers(messages: readonly MessageOut[]): Map<string, AnswerGroupPlace> {
  const groups: AnswerGroup[] = [];
  let open = false; // whether the next assistant message joins the last group

  for (const message of messages) {
    if (message.kind === "task_notification") continue;
    if (message.sender !== "ai") {
      open = false;
      continue;
    }
    const last = groups[groups.length - 1];
    if (open && last) last.members.push(message);
    else groups.push({ head: message, members: [message] });
    open = true;
  }

  const places = new Map<string, AnswerGroupPlace>();
  for (const group of groups) {
    group.members.forEach((member, index) => {
      places.set(member.id, { group, isTail: index === group.members.length - 1 });
    });
  }
  return places;
}

/**
 * What each answer group's one "Worked for …" row holds (WorkedRow), in display
 * order: its messages, and between them the task notices that woke the later
 * ones. The intermediate messages are progress notes, so they fold into the
 * row with the notices; only the last message's answer stays outside it.
 *
 * Every group gets an entry, one-message groups too (their row is the plain
 * one). A notice after a group's last message is left out — it heralds a
 * wake-up that has not joined yet — and so is one after a user turn.
 */
export function workedGroupLayout(
  messages: readonly MessageOut[],
  places: ReadonlyMap<string, AnswerGroupPlace>,
): WorkedGroupLayout[] {
  const layouts: WorkedGroupLayout[] = [];
  let current: { group: AnswerGroup; layout: WorkedGroupLayout } | null = null;
  let notices: WorkedGroupItem[] = [];
  let lastUserIndex = -1;
  const tailIndex = new Map<WorkedGroupLayout, number>();

  messages.forEach((message, index) => {
    if (message.kind === "task_notification") {
      if (current) notices.push({ kind: "notice", message });
      return;
    }
    if (message.sender !== "ai") {
      lastUserIndex = index;
      current = null;
      notices = [];
      return;
    }
    const place = places.get(message.id);
    if (!place) return;
    const isTail = place.isTail;
    if (!current || current.group !== place.group) {
      const layout: WorkedGroupLayout = {
        headId: place.group.head.id,
        items: [{ kind: "member", message, isTail }],
        latest: false,
      };
      layouts.push(layout);
      current = { group: place.group, layout };
    } else {
      current.layout.items.push(...notices, { kind: "member", message, isTail });
    }
    notices = [];
    tailIndex.set(current.layout, index);
  });

  for (const layout of layouts) layout.latest = (tailIndex.get(layout) ?? -1) > lastUserIndex;
  return layouts;
}

/**
 * The text "Copy" puts on the clipboard for a whole group. With `sources`, its
 * citation markers become `[1]`, `[2]` — numbered across the whole answer —
 * followed by one "Sources:" list.
 */
export function answerGroupText(group: AnswerGroup, sources?: CitationSourceMap): string {
  const text = group.members
    .map((member) => (member.content ?? "").trim())
    .filter(Boolean)
    .join("\n\n");
  return sources ? citationsToPlainText(text, sources) : text;
}
