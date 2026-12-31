/**
 * The rows of an opened chain of thought. A long stretch of work reads as a
 * few lines: steps of the same kind that stand next to each other share one row
 * ("Read 3 files", "Tavily · 4 searches"), which opens to the steps themselves.
 *
 * Only what went through is folded. A step that failed, was turned down, waits
 * for the user or still runs keeps a row of its own, so it is never hidden
 * behind a count. Pure, so every case is tested without rendering.
 */
import { i18n } from "@/shared/lib/i18n";
import { isKnownTool, toolLabel } from "@/shared/lib/consts";
import type { ThinkingBlockItem, TimelineThought, TimelineToolExecution } from "@/shared/lib/types";

import { isHistoryRead, LOOK_BACK_TOOL } from "./lookBack";
import type { McpToolOriginOf } from "./mcpToolDirectory";
import { mcpServerOf } from "./mcpToolPresentation";
import { executeOutcome, executeTitle, failureText } from "./toolOutcome";
import { asToolArgs, basename, guidePageName, isMcpTool, parseToolArgs, type ToolArgs } from "./toolPresentation";
import { stepDone } from "./workSummary";

export type StepGroup = {
  kind: "group";
  /** Its first step's id: the row stays the same one while more steps join it. */
  id: string;
  steps: TimelineToolExecution[];
  /** The tool whose icon the row wears. */
  tool: string;
  /** "Read 3 files", "Tavily". */
  title: string;
  /** What it was done to, or how many times: "setup.md, notes.md", "4 searches". */
  note: string;
  /** The user approved at least one of its steps. */
  approved: boolean;
};

export type StepRow =
  | { kind: "thought"; item: TimelineThought }
  | { kind: "step"; item: Exclude<ThinkingBlockItem, TimelineThought> }
  | StepGroup;

const argOf = (args: ToolArgs | null, key: string): string =>
  typeof args?.[key] === "string" ? (args[key] as string) : "";

const argsOf = (tool: TimelineToolExecution): ToolArgs | null => asToolArgs(parseToolArgs(tool.argsText));

/** What a file step touched: `key` tells two apart, `name` is shown. */
type Touched = { key: string; name: string };

const fileAt =
  (arg: string) =>
  (tool: TimelineToolExecution): Touched => {
    const path = argOf(argsOf(tool), arg);
    return { key: path || tool.id, name: path && basename(path) };
  };

/** The tools counted by file, with the words of their row and what each call touched. */
const FILE_TOOLS: Record<string, { words: "read" | "write" | "edit"; touched: (tool: TimelineToolExecution) => Touched }> = {
  read_file: { words: "read", touched: fileAt("file_path") },
  view_image: { words: "read", touched: fileAt("path") },
  user_guide: {
    words: "read",
    touched: (tool) => {
      const page = argOf(argsOf(tool), "page");
      return { key: page || tool.id, name: page && guidePageName(page) };
    },
  },
  write_file: { words: "write", touched: fileAt("file_path") },
  edit_file: { words: "edit", touched: fileAt("file_path") },
};

const FILE_SEARCHES = new Set(["ls", "glob", "grep"]);

/** A command is always a row that opens to its panel, even alone: the panel is too tall for a line. */
const COMMAND_KEY = "execute";

const canFold = (item: ThinkingBlockItem): item is TimelineToolExecution =>
  stepDone(item) &&
  // A partial success has a line of its own to show.
  !failureText(item) &&
  (item.name !== "execute" || executeOutcome(item).status.tone === "ok");

/** The server behind a step, by name; empty for our own tools. */
const serverOf = (tool: TimelineToolExecution, originOf?: McpToolOriginOf | null): string =>
  originOf?.(tool.name)?.serverName ?? (isMcpTool(tool.name) ? mcpServerOf(tool.name) : "");

/** What a step may share its row with; null for a tool nothing is known about. */
function kindKey(tool: TimelineToolExecution, originOf?: McpToolOriginOf | null): string | null {
  const server = serverOf(tool, originOf);
  if (server) return `server:${server}`;
  // Older chats read the kept history as a file: a look back, never a file read.
  if (isHistoryRead(tool.name, argsOf(tool))) return LOOK_BACK_TOOL;
  const file = FILE_TOOLS[tool.name];
  if (file) return file.words;
  if (FILE_SEARCHES.has(tool.name)) return "searchFiles";
  return isKnownTool(tool.name) ? tool.name : null;
}

function wordsOf(steps: TimelineToolExecution[], originOf?: McpToolOriginOf | null): Pick<StepGroup, "title" | "note"> {
  const count = steps.length;
  const [first] = steps;
  const server = serverOf(first, originOf);
  const searches = () => i18n.t("chat:stepGroups.searches", { count });
  if (server) {
    const allSearch = steps.every((step) => /search/i.test(originOf?.(step.name)?.tool ?? step.name));
    return { title: server, note: allSearch ? searches() : i18n.t("chat:toolMeta.tools", { count }) };
  }
  if (kindKey(first, originOf) === LOOK_BACK_TOOL) {
    return { title: i18n.t("chat:toolTitle.lookedBack"), note: i18n.t("chat:stepGroups.times", { count }) };
  }
  if (FILE_TOOLS[first.name]) {
    // The same file twice is one file.
    const touched = new Map(steps.map((step) => FILE_TOOLS[step.name].touched(step)).map(({ key, name }) => [key, name]));
    return {
      title: i18n.t(`chat:stepGroups.${FILE_TOOLS[first.name].words}`, { count: touched.size }),
      note: [...touched.values()].filter(Boolean).join(", "),
    };
  }
  if (FILE_SEARCHES.has(first.name)) return { title: i18n.t("chat:stepGroups.searchedFiles"), note: searches() };
  if (first.name === "web_search") return { title: i18n.t("chat:stepGroups.searchedWeb"), note: searches() };
  if (first.name === "execute") {
    return {
      title: i18n.t("chat:stepGroups.run", { count }),
      note: steps.map((step) => executeTitle(argsOf(step))).filter(Boolean).join(", "),
    };
  }
  return { title: toolLabel(first.name), note: i18n.t("chat:stepGroups.times", { count }) };
}

/** Neighbours of one kind as the row they make: a step alone stays itself, except a command. */
function rowOf(key: string, steps: TimelineToolExecution[], originOf?: McpToolOriginOf | null): StepRow {
  if (steps.length === 1 && key !== COMMAND_KEY) return { kind: "step", item: steps[0] };
  return {
    kind: "group",
    id: steps[0].id,
    steps,
    tool: key === LOOK_BACK_TOOL ? key : steps[0].name,
    ...wordsOf(steps, originOf),
    approved: steps.some((step) => step.approval?.status === "approved"),
  };
}

/** The block's steps as the rows it shows, in order. */
export function stepGroups(items: readonly ThinkingBlockItem[], originOf?: McpToolOriginOf | null): StepRow[] {
  const runs: Array<{ key: string; steps: TimelineToolExecution[] } | StepRow> = [];
  for (const item of items) {
    const key = canFold(item) ? kindKey(item, originOf) : null;
    if (key && item.kind === "tool") {
      const last = runs.at(-1);
      if (last && "key" in last && last.key === key) last.steps.push(item);
      else runs.push({ key, steps: [item] });
    } else {
      runs.push(item.kind === "thought" ? { kind: "thought", item } : { kind: "step", item });
    }
  }
  return runs.map((run) => ("key" in run ? rowOf(run.key, run.steps, originOf) : run));
}
