/**
 * The steps on a live page's card while it is built, read from the answer's
 * own tool calls: the page has no progress events, but the agent looks at the
 * uploads and writes the files with the same tools as always. Said in plain
 * words, never a tool's name or a path. The calls the card tells are left out
 * of the answer's thoughts (`TimelineSequence`), so nothing is said twice; one
 * that failed, was turned down or is none of the page's stays there. Pure.
 */
import { i18n } from "@/shared/lib/i18n";
import { fileTypeOf } from "@/shared/lib/fileKind";
import { partialToolArgs } from "@/shared/lib/partialToolArgs";
import type { LivePageBlock, RunTimeline, TimelineToolExecution } from "@/shared/lib/types";

import { countLines, newestLines } from "./liveText";
import { pageSketch, type PageSketch } from "./pageSketch";
import { stepFailed } from "./toolOutcome";
import { basename, parseToolArgs } from "./toolPresentation";

/** `run`: the answer is live, or how it ended; undefined when no run is known (nothing can come any more). */
export type LivePageRun = "live" | "completed" | "failed" | "cancelled" | undefined;

export type LivePageStepId = "photos" | `read:${string}` | "files" | "write" | "check";

export type LivePageStep = {
  id: LivePageStepId;
  text: string;
  state: "done" | "active" | "ahead";
};

/** A file of the page while it is written. */
export type LivePageFile = {
  name: string;
  /** Its lines so far; null where they are not known (a change inside a file that is there). */
  lines: number | null;
  /** It is the one, or one of those, being written now. */
  writing: boolean;
};

export type LivePageProgress = {
  steps: LivePageStep[];
  /** What is happening now, in one line. */
  live: string;
  /** While the page is written and checked: its newest files. */
  files: LivePageFile[];
  /** The lines of all its files together. */
  lineCount: number;
  /** The newest code of the page; "" until its first characters. */
  code: string;
  /** Which line of its file the last line of `code` is; null where it is not known (a change inside a file). */
  codeLine: number | null;
  /** When the agent began the page (ms); null when its calls carry no time. */
  startedAt: number | null;
};

const READ_TOOLS = new Set(["read_file", "view_image"]);
const WRITE_TOOLS = new Set(["write_file", "edit_file"]);

/** Enough of the arguments to hold the path, without reading a whole page's text on every token. */
const ARGS_HEAD = 1000;

/** More files than this are one step ("Read your 7 files"). */
const MAX_FILE_STEPS = 3;

const UPLOAD_PATH = /^\/?(?:conversation\/)?input\/(.+)$/;
/** An upload a command opens: in quotes (its name may have spaces), or up to the next space. */
const UPLOAD_IN_COMMAND = /\binput\/(?:([^'"`\n]+?\.\w{1,8})(?=['"`])|([^\s'"`;|&()<>]+\.\w{1,8}))/g;

/** The files named on the card, and the lines of code over them. */
const MAX_FILES = 3;
const CODE_LINES = 14;

// By call, for the two readers below: a settled one keeps its identity, and the
// one being written is a new object with every piece, so it is read again.
const paths = new WeakMap<TimelineToolExecution, string>();
const written = new WeakMap<TimelineToolExecution, { lines: number | null; code: string }>();

/** What a file tool was pointed at; "" while its arguments have not said yet. */
function pathOf(tool: TimelineToolExecution): string {
  let path = paths.get(tool);
  if (path === undefined) {
    path = readPath(tool);
    paths.set(tool, path);
  }
  return path;
}

/** What a write has put down so far: its lines, and the newest of its code. */
function writtenBy(tool: TimelineToolExecution): { lines: number | null; code: string } {
  let read = written.get(tool);
  if (!read) {
    const { values } = partialToolArgs(tool.argsText);
    const text = (tool.name === "edit_file" ? values.new_string : values.content) ?? "";
    read = { lines: tool.name === "edit_file" ? null : countLines(text), code: newestLines(text, CODE_LINES) };
    written.set(tool, read);
  }
  return read;
}

function readPath(tool: TimelineToolExecution): string {
  const read = (text: string) => {
    const { values, closed } = partialToolArgs(text);
    return ["file_path", "path"].map((key) => (closed.has(key) ? values[key] : "")).find(Boolean) ?? "";
  };
  return (
    read(tool.argsText.slice(0, ARGS_HEAD)) ||
    // A path written after the content: read once the arguments are whole.
    (tool.state !== "input-streaming" && tool.argsText.length > ARGS_HEAD ? read(tool.argsText) : "")
  );
}

const inPage = (path: string, folder: string): boolean =>
  new RegExp(`^/?(?:conversation/)?output/${folder}(?:/|$)`).test(path);

const uploadName = (path: string): string | null => {
  const match = UPLOAD_PATH.exec(path);
  return match ? basename(match[1]) : null;
};

const ownToolCalls = (timeline: RunTimeline): TimelineToolExecution[] =>
  timeline.blocks.flatMap((one) =>
    one.kind === "thinking" ? one.items.filter((item): item is TimelineToolExecution => item.kind === "tool") : [],
  );

/** The answer's own tool calls between the page's two events. */
const pageTools = (block: LivePageBlock, timeline: RunTimeline): TimelineToolExecution[] =>
  ownToolCalls(timeline).slice(block.toolsBefore, block.toolsUntil ?? undefined);

/** What each file of the page holds, from the calls that wrote it whole: the last one counts. */
function filesWritten(tools: readonly TimelineToolExecution[], folder: string): Map<string, TimelineToolExecution> {
  const files = new Map<string, TimelineToolExecution>();
  for (const tool of tools) {
    if (tool.name !== "write_file" || !isTold(tool, folder)) continue;
    files.set(pathOf(tool), tool);
  }
  return files;
}

/** The last picture of a page, by the call that wrote its index.html, and the style it was made with. */
const sketches = new WeakMap<TimelineToolExecution, { styles: TimelineToolExecution[]; sketch: PageSketch | null }>();

/**
 * What the page looks like so far (`pageSketch`), from the files the agent
 * wrote in this answer; null when none of it can be drawn: no index.html yet,
 * a page changed by small edits, one its script builds.
 */
export function livePageSketch(block: LivePageBlock, timeline: RunTimeline | null): PageSketch | null {
  if (!timeline) return null;
  const files = [...filesWritten(pageTools(block, timeline), block.folder)];
  const index = files.find(([path]) => basename(path) === "index.html")?.[1];
  if (!index) return null;
  const styles = files.flatMap(([path, tool]) => (path.endsWith(".css") ? [tool] : []));
  const last = sketches.get(index);
  if (last && last.styles.length === styles.length && styles.every((tool, at) => tool === last.styles[at])) return last.sketch;
  const textOf = (tool: TimelineToolExecution) => partialToolArgs(tool.argsText).values.content ?? "";
  const sketch = pageSketch(textOf(index), styles.map(textOf).join("\n"));
  sketches.set(index, { styles, sketch });
  return sketch;
}

/** A call the card tells: it reads an upload or works in the page's folder, and was not refused. */
function isTold(tool: TimelineToolExecution, folder: string): boolean {
  if (!READ_TOOLS.has(tool.name) && !WRITE_TOOLS.has(tool.name)) return false;
  if (tool.approval?.status === "rejected" || stepFailed(tool)) return false;
  const path = pathOf(tool);
  return inPage(path, folder) || (READ_TOOLS.has(tool.name) && uploadName(path) !== null);
}

/**
 * The ids of the calls the answer's page cards tell. A page whose run ended
 * before it was ready tells nothing any more, so its calls are shown as usual.
 */
export function itemsToldByPages(timeline: RunTimeline, live: boolean): ReadonlySet<string> {
  const told = new Set<string>();
  for (const block of timeline.blocks) {
    if (block.kind !== "live_page" || (!block.ready && !live)) continue;
    for (const tool of pageTools(block, timeline)) {
      // One that has not said its file yet is most likely the page's: its row
      // would come and go under the card with every file.
      const unnamed = !block.ready && tool.state === "input-streaming" && WRITE_TOOLS.has(tool.name) && !pathOf(tool);
      if (unnamed || isTold(tool, block.folder)) told.add(tool.id);
    }
  }
  return told;
}

/** The page's own files its index.html points to, by the call that wrote it (settled items keep their identity). */
const pointedTo = new WeakMap<TimelineToolExecution, string[]>();

function filesPointedTo(index: TimelineToolExecution): string[] {
  let files = pointedTo.get(index);
  if (!files) {
    const args = parseToolArgs(index.argsText);
    const html = args && typeof args === "object" && "content" in args ? String(args.content) : "";
    files = [...html.matchAll(/\b(?:src|href)\s*=\s*["']([^"'#?:]+)["'?#]/g)]
      .map((match) => match[1].replace(/^\.\//, ""))
      .filter((path) => !path.startsWith("../") && !path.startsWith("/"));
    pointedTo.set(index, files);
  }
  return files;
}

const running = (tool: TimelineToolExecution): boolean =>
  tool.state === "input-streaming" || tool.state === "input-available";

/** Whether the writing seems over: nothing is being written, and all that index.html names is there. */
function isWritten(writes: TimelineToolExecution[], folder: string): boolean {
  if (writes.some(running)) return false;
  const there = new Set(writes.map((tool) => pathOf(tool).replace(new RegExp(`^.*?output/${folder}/`), "")));
  const index = writes.filter((tool) => tool.name === "write_file" && basename(pathOf(tool)) === "index.html").at(-1);
  // Changing a page that is there needs no new index.html.
  if (!index) return writes.every((tool) => tool.name === "edit_file");
  return filesPointedTo(index).every((path) => there.has(path));
}

/** The card's steps and its live line while the page is built. */
export function livePageProgress(block: LivePageBlock, timeline: RunTimeline | null): LivePageProgress {
  const tools = timeline ? pageTools(block, timeline) : [];
  const photos: string[] = [];
  const files: string[] = [];
  const writes: TimelineToolExecution[] = [];
  let lastRead: { photo: boolean; name: string } | null = null;

  const readUpload = (name: string, photo: boolean) => {
    const seen = photo ? photos : files;
    if (!seen.includes(name)) seen.push(name);
    lastRead = { photo, name };
  };
  for (const tool of tools) {
    if (tool.name === "execute" && tool.approval?.status !== "rejected" && !stepFailed(tool)) {
      // The command keeps its own row in the answer: here only which files it opens.
      const command = partialToolArgs(tool.argsText).values.command ?? "";
      for (const [, quoted, plain] of command.matchAll(UPLOAD_IN_COMMAND)) {
        const name = basename(quoted ?? plain);
        if (fileTypeOf("", name) !== "image") readUpload(name, false);
      }
      continue;
    }
    if (!isTold(tool, block.folder)) continue;
    if (WRITE_TOOLS.has(tool.name)) writes.push(tool);
    else {
      const name = uploadName(pathOf(tool));
      if (name) readUpload(name, tool.name === "view_image" || fileTypeOf("", name) === "image");
    }
  }

  const reads: Omit<LivePageStep, "state">[] = [];
  if (photos.length) reads.push({ id: "photos", text: i18n.t("livepages:steps.photos", { count: photos.length }) });
  if (files.length > MAX_FILE_STEPS) reads.push({ id: "files", text: i18n.t("livepages:steps.files", { count: files.length }) });
  else for (const name of files) reads.push({ id: `read:${name}`, text: i18n.t("livepages:steps.read", { name }) });

  // Exactly one step is under way: the last one begun, until the next begins.
  const last = lastRead as { photo: boolean; name: string } | null;
  let active: LivePageStepId | null = null;
  let live = i18n.t("livepages:live.starting");
  let pageFiles: LivePageFile[] = [];
  if (writes.length) {
    // Each file once, as its latest write left it, in the order they began.
    const latest = new Map<string, LivePageFile>();
    for (const tool of writes) {
      const path = pathOf(tool);
      const { lines } = writtenBy(tool);
      latest.set(path, {
        name: basename(path),
        lines: lines ?? latest.get(path)?.lines ?? null,
        writing: tool.state === "input-streaming",
      });
    }
    pageFiles = [...latest.values()];
    if (isWritten(writes, block.folder)) {
      active = "check";
      live = i18n.t("livepages:live.check");
    } else {
      active = "write";
      const now = pageFiles.filter((file) => file.writing).at(-1) ?? pageFiles[pageFiles.length - 1];
      live = i18n.t("livepages:live.writing", { name: now.name });
    }
  } else if (last) {
    active = last.photo ? "photos" : files.length > MAX_FILE_STEPS ? "files" : `read:${last.name}`;
    live = last.photo || active === "files" ? last.name : i18n.t("livepages:live.reading");
  }

  const order: Omit<LivePageStep, "state">[] = [
    ...reads,
    { id: "write", text: i18n.t("livepages:steps.write") },
    { id: "check", text: i18n.t("livepages:steps.check") },
  ];
  const stateOf = (id: LivePageStepId): LivePageStep["state"] => {
    if (id === active) return "active";
    if (id === "check") return "ahead";
    if (id === "write") return active === "check" ? "done" : "ahead";
    return "done";
  };
  // The one being written, else the last one that was: the picture never goes back to a sketch.
  const coded = [...writes].reverse().filter((tool) => writtenBy(tool).code.trim());
  const newest = coded.find((tool) => tool.state === "input-streaming") ?? coded[0];
  const shown = newest ? writtenBy(newest) : null;
  const own = timeline ? ownToolCalls(timeline) : [];
  const before = own[block.toolsBefore - 1];
  const began = before?.name === "start_page" ? before : own[block.toolsBefore];
  return {
    steps: order.map((step) => ({ ...step, state: stateOf(step.id) })),
    live,
    files: pageFiles.slice(-MAX_FILES),
    lineCount: pageFiles.reduce((sum, file) => sum + (file.lines ?? 0), 0),
    code: shown?.code ?? "",
    codeLine: shown?.lines ?? null,
    startedAt: began?.startedAt ?? null,
  };
}
