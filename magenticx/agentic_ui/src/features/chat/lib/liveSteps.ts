/**
 * What a running answer is writing, when it is more than one thing: the calls a
 * model makes side by side (three files at once), and the calls that have no
 * step because their result is a card of its own (`ToolDraft`: a sub-agent being
 * started, a chart). Pure.
 */
import { i18n } from "@/shared/lib/i18n";
import { partialToolArgs } from "@/shared/lib/partialToolArgs";
import type { ThinkingBlockItem, TimelineToolExecution, ToolDraft } from "@/shared/lib/types";

import { subagentName } from "./toolPresentation";

/** More calls than this side by side: the newest of them. */
const MAX_STEPS = 4;

/** It came back, or was turned down and never will. */
const settled = (tool: TimelineToolExecution): boolean =>
  tool.state === "output-available" || tool.state === "output-error" || tool.approval?.status === "rejected";

/**
 * The newest step of a block, with the calls made side by side with it: those
 * before it that had not come back when it began. They stay together until a
 * later step begins, so none of them leaves while it is still being read.
 */
export function newestSteps(items: readonly ThinkingBlockItem[]): readonly ThinkingBlockItem[] {
  const newest = items.at(-1);
  if (!newest) return [];
  if (newest.kind !== "tool") return [newest];
  let from = items.length - 1;
  for (let at = from - 1; at >= 0; at -= 1) {
    const item = items[at];
    if (item.kind !== "tool") break;
    const beside =
      !settled(item) ||
      (item.endedAt !== undefined && newest.startedAt !== undefined && item.endedAt > newest.startedAt);
    if (!beside) break;
    from = at;
  }
  return items.slice(from);
}

/** Those of `newestSteps` a collapsed block has room for. */
export const shownSteps = (steps: readonly ThinkingBlockItem[]): readonly ThinkingBlockItem[] => steps.slice(-MAX_STEPS);

/** Files being written side by side, counted ("Writing 3 files…"); null for one, or for anything else. */
export function filesBeingWritten(items: readonly ThinkingBlockItem[]): string | null {
  const steps = newestSteps(items);
  if (steps.length < 2 || steps.some((item) => item.kind !== "tool" || item.name !== "write_file" || item.approval)) return null;
  if (steps.every((item) => item.kind === "tool" && settled(item))) return null;
  return i18n.t("chat:liveStep.writeFiles", { count: steps.length });
}

/** The arguments' own text: without what is inside a list or an object, whose keys may be called the same. */
function topLevel(json: string): string {
  let depth = 0;
  let quoted = false;
  let out = "";
  for (let at = 0; at < json.length; at += 1) {
    const char = json[at];
    if (quoted) {
      const escaped = char === "\\" && at + 1 < json.length;
      if (depth < 2) out += escaped ? char + json[at + 1] : char;
      if (escaped) at += 1;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    if (char === "}" || char === "]") depth -= 1;
    if (depth < 2) out += char;
    if (char === "{" || char === "[") depth += 1;
  }
  return out;
}

/** A sub-agent's start as far as it is written: its name once it is whole, its task so far. */
export function draftedStart(draft: ToolDraft): { name: string; description: string } {
  const { values, closed } = partialToolArgs(draft.text);
  return {
    name: closed.has("subagent_type") ? values.subagent_type : "",
    description: values.description ?? "",
  };
}

/** A chart's words as far as they are written. */
export function draftedChart(draft: ToolDraft): { title: string; subtitle: string } {
  const { values } = partialToolArgs(topLevel(draft.text));
  return { title: values.title ?? "", subtitle: values.subtitle ?? "" };
}

/** What the drafts say is being done now; null without any. */
export function draftsTitle(drafts: readonly ToolDraft[]): string | null {
  const newest = [...drafts].reverse().find((one) => !one.done) ?? drafts.at(-1);
  if (!newest) return null;
  if (newest.tool === "render_chart") return i18n.t("chat:liveStep.chart");
  const count = drafts.filter((one) => one.tool === newest.tool).length;
  if (count > 1) return i18n.t("chat:liveStep.startSubagents", { count });
  const { name } = draftedStart(newest);
  return name
    ? i18n.t("chat:liveStep.startSubagent", { name: subagentName(name) })
    : i18n.t("chat:liveStep.startASubagent");
}
