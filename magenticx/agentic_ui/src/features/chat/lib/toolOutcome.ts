/**
 * How a tool step ended, in words a person reads: whether it failed, why (in a
 * few plain words, never the raw message), what a sandbox command was for and
 * how it ended. Pure functions only — the step views (`message_parts/
 * tool_views/`) draw what these return.
 *
 * Every parser is tolerant: a result is semi-trusted text that may be cut, an
 * error or a format a newer tool changed. Anything unrecognised falls back to
 * the message's own first sentence, never to a raw dump.
 */
import { parseEvictedToolResult } from "@/shared/lib/evictedToolResult";
import { i18n } from "@/shared/lib/i18n";
import { partialToolArgs } from "@/shared/lib/partialToolArgs";
import type { TimelineToolExecution } from "@/shared/lib/types";

import {
  ARCHIVE_CONVERSATIONS_TOOL,
  conversationToolError,
  PIN_CONVERSATIONS_TOOL,
  RENAME_CONVERSATIONS_TOOL,
  START_CONVERSATION_TOOL,
} from "./conversationTools";
import { CREATE_SCHEDULE_TOOL, DELETE_SCHEDULE_TOOL, UPDATE_SCHEDULE_TOOL } from "./scheduleTools";
import {
  basename,
  humaniseName,
  isCommentTool,
  isRoutineSuccess,
  LIST_COMMENTS_TOOL,
  parseCommandOutput,
  REVIEW_SUGGESTIONS_TOOL,
  splitCommandStreams,
  subagentName,
  type ToolArgs,
} from "./toolPresentation";

const str = (args: ToolArgs | null | undefined, key: string): string =>
  typeof args?.[key] === "string" ? (args[key] as string) : "";

// ---------------------------------------------------------------------------
// Arguments still streaming
// ---------------------------------------------------------------------------

/** The tools that write a file: their step is there, and says so, before their first argument is. */
const FILE_WRITERS = new Set(["write_file", "edit_file"]);

/** A file that was written: its step says so, and nothing is being written any more. */
export const isFileBack = (tool: TimelineToolExecution): boolean =>
  FILE_WRITERS.has(tool.name) && (tool.state === "output-available" || tool.state === "output-error");

/** Whether a call's arguments are still being written, from the moment that shows. */
export const isBeingWritten = (tool: TimelineToolExecution, args: unknown): boolean =>
  tool.state === "input-streaming" && (typeof args === "string" || (args === null && FILE_WRITERS.has(tool.name)));

/**
 * The live title of a file being written or edited ("Writing summary.md…"),
 * read from the partial arguments; null for any other tool, whose title falls
 * back to its label until its arguments are complete.
 */
export function streamingToolTitle(name: string, argsText: string): string | null {
  if (name === "edit_file") return liveStepTitle(name, argsText);
  if (name !== "write_file") return null;
  const { values, closed } = partialToolArgs(argsText);
  return closed.has("file_path")
    ? i18n.t("chat:toolOutcome.writingFile", { file: basename(values.file_path) })
    : i18n.t("chat:toolOutcome.writingAFile");
}

/**
 * What a running call does, as an action ("Reading report.pdf…", "Running a
 * command…"): the header of a live chain of thought, whose step under it shows
 * the details. Null for a tool with no such words.
 */
export function liveStepTitle(name: string, argsText: string): string | null {
  const { values, closed } = partialToolArgs(argsText);
  const file = (key: string) => (closed.has(key) ? basename(values[key]) : "");
  const path = file("file_path");
  switch (name) {
    case "read_file":
      return path ? i18n.t("chat:liveStep.read", { name: path }) : i18n.t("chat:liveStep.readAFile");
    case "write_file":
      return streamingToolTitle(name, argsText);
    case "edit_file":
      return path ? i18n.t("chat:liveStep.edit", { name: path }) : i18n.t("chat:liveStep.editAFile");
    case "view_image":
      return file("path") ? i18n.t("chat:liveStep.view", { name: file("path") }) : i18n.t("chat:liveStep.readAFile");
    case "ls":
    case "glob":
    case "grep":
      return i18n.t("chat:liveStep.searchFiles");
    case "execute":
      return i18n.t("chat:liveStep.run");
    case "web_search":
      return i18n.t("chat:liveStep.searchWeb");
    case "remember":
      return i18n.t("chat:liveStep.remember");
    case "render_chart":
      return i18n.t("chat:liveStep.chart");
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** A path as it reads under the folder that was listed or searched (`input/a.csv`). */
export function relativePath(path: string, base: string): string {
  const prefix = base ? (base.endsWith("/") ? base : `${base}/`) : "";
  if (prefix && prefix !== "/" && path.startsWith(prefix)) return path.slice(prefix.length) || basename(path);
  return path.replace(/^\/+/, "");
}

/** A relative path split into its name and the folder before it (`input/`). */
export function splitRelative(rel: string): { name: string; dir: string } {
  const at = rel.lastIndexOf("/");
  return at >= 0 ? { name: rel.slice(at + 1), dir: rel.slice(0, at + 1) } : { name: rel, dir: "" };
}

// ---------------------------------------------------------------------------
// Failures in plain words
// ---------------------------------------------------------------------------

/**
 * The step's failure or refusal text, or null when it did what it was asked.
 * A refusal often comes back as a normal result (`Could not …`, `Error: …`, a
 * write that is not its routine success sentence), so the state alone is not
 * enough. The canvas tools say their own refusals and are not read here.
 */
export function failureText(tool: TimelineToolExecution): string | null {
  // The canvas tools word their own refusals (CommentToolViews) and keep their row as it is.
  if (isCommentTool(tool.name) || tool.name === LIST_COMMENTS_TOOL || tool.name === REVIEW_SUGGESTIONS_TOOL) return null;
  const result = tool.result?.trim() ?? "";
  if (tool.state === "output-error") return result || i18n.t("chat:toolOutcome.itFailed");
  if (tool.state !== "output-available") return null;
  switch (tool.name) {
    case START_CONVERSATION_TOOL:
    case RENAME_CONVERSATIONS_TOOL:
    case PIN_CONVERSATIONS_TOOL:
    case ARCHIVE_CONVERSATIONS_TOOL:
    case CREATE_SCHEDULE_TOOL:
    case UPDATE_SCHEDULE_TOOL:
    case DELETE_SCHEDULE_TOOL:
      return conversationToolError(result);
    case "write_file":
    case "edit_file":
    case "remember":
    case "forget":
    case "create_skill":
    case "cancel_async_task":
      return isRoutineSuccess(tool.name, result) ? null : result;
    default:
      return /^(Error:|Could not |Couldn't )/.test(result) ? result : null;
  }
}

/** A partial success (a skill created but not switched on): amber, not a failure. */
export const isPartialSuccess = (tool: TimelineToolExecution): boolean =>
  tool.name === "create_skill" && /could not enable it/.test(tool.result ?? "");

/** Whether the step failed outright — its row turns red and the block's title skips it. */
export const stepFailed = (tool: TimelineToolExecution): boolean =>
  Boolean(failureText(tool)) && !isPartialSuccess(tool);

/** A message's first sentence, without its closing period. */
const firstSentence = (text: string): string => {
  const match = /^(.+?[.!?])(\s|$)/.exec(text.trim());
  return (match ? match[1] : text.trim()).replace(/\.$/, "");
};

/** The prefixes a failure message carries before its point (`Error:`, `Tool 'x' failed: McpError:`). */
const withoutPrefixes = (raw: string): string =>
  raw
    .trim()
    .replace(/^Error:\s*/, "")
    .replace(/^Tool '[^']+' failed:\s*/, "")
    .replace(/^[A-Z][A-Za-z]*(Error|Exception|Timeout):\s*/, "")
    .replace(/^Could not [^:]+:\s*/, "")
    .replace(/^Couldn't [^:]+:\s*/, "");

/** Why a step failed, in a few plain words ("file not found"). */
export function humanReason(raw: string): string {
  const text = withoutPrefixes(raw);
  let match: RegExpExecArray | null;
  if (/^File '.+' not found$/.test(text)) return i18n.t("chat:toolOutcome.reason.fileNotFound");
  if (/^String not found in file/.test(text)) return i18n.t("chat:toolOutcome.reason.textGone");
  if (/permission denied for write on .* deny rule/.test(text)) return i18n.t("chat:toolOutcome.reason.cantWrite");
  if ((match = /is not a viewable image \(\.(\w+)\)/.exec(text))) {
    return i18n.t("chat:toolOutcome.reason.imageType", { type: match[1].toUpperCase() });
  }
  if (/both 'summary' and 'content' are required/.test(text)) return i18n.t("chat:toolOutcome.reason.emptyMemory");
  if (/^Sandbox execution is unavailable/.test(text)) return i18n.t("chat:toolOutcome.reason.sandboxDown");
  if (/could not enable it/.test(text)) {
    return i18n.t("chat:toolOutcome.reason.notEnabled");
  }
  const sentence = firstSentence(text);
  return sentence.charAt(0).toLowerCase() + sentence.slice(1);
}

/**
 * Failures that read best as a sentence of their own rather than "Couldn't …
 * — reason" ("That task no longer exists"). `warn`: nothing went wrong, there
 * was just nothing to do.
 */
export function ownFailureSentence(raw: string): { lead: string; reason: string; warn?: boolean } | null {
  const text = raw.trim();
  let match: RegExpExecArray | null;
  if ((match = /Unknown async subagent type `(.+?)`\. Available types: (.+?)\.?$/.exec(text))) {
    return {
      lead: i18n.t("chat:toolOutcome.own.noSubagent", { name: match[1] }),
      reason: i18n.t("chat:toolOutcome.own.available", { types: match[2] }),
    };
  }
  if (/^No tracked task found/.test(text)) return { lead: i18n.t("chat:toolOutcome.own.taskGone"), reason: "" };
  if ((match = /already finished \((\w+)\); nothing to cancel/.exec(text))) {
    return {
      lead: i18n.t("chat:toolOutcome.own.alreadyFinished"),
      reason: match[1] === "success" ? i18n.t("chat:toolOutcome.own.nothingToStop") : match[1],
      warn: true,
    };
  }
  if ((match = /^No memory named '(.+?)'/.exec(text))) {
    return {
      lead: i18n.t("chat:toolOutcome.own.noMemory", { name: match[1] }),
      reason: i18n.t("chat:toolOutcome.own.nothingToForget"),
      warn: true,
    };
  }
  return null;
}

/** "Couldn't read budget.xlsx" — what the step was trying to do. */
export function failureLead(tool: TimelineToolExecution, args: ToolArgs | null, title: string): string {
  const file = basename(str(args, "file_path") || str(args, "path"));
  switch (tool.name) {
    case "read_file":
      return i18n.t("chat:toolOutcome.lead.read", { file });
    case "write_file":
      return i18n.t("chat:toolOutcome.lead.write", { file });
    case "edit_file":
      return i18n.t("chat:toolOutcome.lead.edit", { file });
    case "ls":
      return file ? i18n.t("chat:toolOutcome.lead.list", { file }) : i18n.t("chat:toolOutcome.lead.listFolder");
    case "glob":
    case "grep":
      return i18n.t("chat:toolOutcome.lead.search");
    case "execute":
      return i18n.t("chat:toolOutcome.lead.run");
    case "view_image":
      return i18n.t("chat:toolOutcome.lead.preview", { file });
    case "remember":
      return i18n.t("chat:toolOutcome.lead.saveMemory");
    case "forget":
      return i18n.t("chat:toolOutcome.lead.nothingToForget");
    case "create_skill":
      return isPartialSuccess(tool)
        ? i18n.t("chat:toolOutcome.lead.skill", { name: str(args, "name") })
        : i18n.t("chat:toolOutcome.lead.createSkill");
    case "start_async_task":
      return i18n.t("chat:toolOutcome.lead.startSubagent", {
        name: subagentName(str(args, "subagent_type") || "sub-agent"),
      });
    case START_CONVERSATION_TOOL:
      return i18n.t("chat:toolOutcome.lead.startConversation");
    case RENAME_CONVERSATIONS_TOOL:
    case PIN_CONVERSATIONS_TOOL:
    case ARCHIVE_CONVERSATIONS_TOOL:
      return i18n.t("chat:toolOutcome.lead.changeConversations");
    case CREATE_SCHEDULE_TOOL:
      return i18n.t("chat:toolOutcome.lead.createSchedule");
    case UPDATE_SCHEDULE_TOOL:
      return i18n.t("chat:toolOutcome.lead.changeSchedule");
    case DELETE_SCHEDULE_TOOL:
      return i18n.t("chat:toolOutcome.lead.deleteSchedules");
    case "message_agent":
      return i18n.t("chat:toolOutcome.lead.messageAgent");
    case "check_subagent":
    case "check_session":
      return i18n.t("chat:toolOutcome.lead.checkSession");
    case "update_async_task":
      return i18n.t("chat:toolOutcome.lead.updateTask");
    case "check_async_task":
      return i18n.t("chat:toolOutcome.lead.checkTask");
    case "cancel_async_task":
      return i18n.t("chat:toolOutcome.lead.stopTask");
    case "search_past_conversations":
      return i18n.t("chat:toolOutcome.lead.searchPast");
    default:
      return i18n.t("chat:toolOutcome.lead.failed", { title });
  }
}

/**
 * An MCP server's failure by what the user can do about it: sign in again
 * (`auth`), wait for a server that did not answer (`timeout`, with its
 * seconds), or read the message's first sentence (`other`).
 */
export function mcpFailure(raw: string): { kind: "auth" } | { kind: "timeout"; seconds?: string } | { kind: "other"; message: string } {
  const text = withoutPrefixes(raw);
  if (/\b(401|403)\b|authentication required|unauthori[sz]ed|forbidden|token was rejected/i.test(raw)) return { kind: "auth" };
  if (/timeout|timed out|did not answer|didn't answer|connecterror|connection refused/i.test(raw)) {
    const seconds = /(\d+)\s*s\b/.exec(text)?.[1];
    return seconds ? { kind: "timeout", seconds } : { kind: "timeout" };
  }
  return { kind: "other", message: firstSentence(text) };
}

/** A background task's failure in two or three words ("timed out"). */
export function taskErrorWords(error: string): string {
  if (/timeout/i.test(error)) return i18n.t("chat:toolOutcome.timedOut");
  const match = /\(([A-Za-z]+)\)/.exec(error);
  return match ? humaniseName(match[1].replace(/Error$/, "")).toLowerCase() : firstSentence(error).toLowerCase();
}

// ---------------------------------------------------------------------------
// execute
// ---------------------------------------------------------------------------

/**
 * What a command is for, in words, when the agent gave no `description`:
 * "run the tests", "show server.log", "install packages and run analyse.py".
 */
export function commandPhrase(command: string): string {
  const parts = command
    .split(/&&|;|\n/)
    .map((part) => part.trim())
    .filter((part) => part && !/^cd\s/.test(part) && part !== "EOF");
  const say = (part: string): string | null => {
    let match: RegExpExecArray | null;
    if (/(^|\s)(pytest|python -m pytest|npm (run )?test|go test|cargo test)/.test(part)) return i18n.t("chat:toolOutcome.phrase.tests");
    if (/^(pip|pip3|npm|pnpm|yarn|apt(-get)?) (install|add|i)\b/.test(part)) return i18n.t("chat:toolOutcome.phrase.install");
    if (/^python3? -\s*<</.test(part) || /^python3? -c/.test(part)) return i18n.t("chat:toolOutcome.phrase.pythonSnippet");
    if ((match = /^python3? (\S+\.py)/.exec(part))) return i18n.t("chat:toolOutcome.phrase.run", { name: basename(match[1]) });
    if ((match = /^(node|bash|sh) (\S+)/.exec(part))) return i18n.t("chat:toolOutcome.phrase.run", { name: basename(match[2]) });
    if ((match = /^(cat|head|tail|less) (\S+)/.exec(part))) return i18n.t("chat:toolOutcome.phrase.show", { name: basename(match[2]) });
    if ((match = /^ls\b\s*(-\S+\s*)*(\S+)?/.exec(part))) return match[2]
        ? i18n.t("chat:toolOutcome.phrase.list", { name: basename(match[2]) })
        : i18n.t("chat:toolOutcome.phrase.listFiles");
    return null;
  };
  const phrases = [...new Set(parts.map(say).filter((phrase): phrase is string => phrase !== null))];
  if (phrases.length === 1) return phrases[0];
  if (phrases.length) return i18n.t("chat:toolOutcome.phrase.and", { first: phrases[0], second: phrases[1] });
  const first = parts[0]?.split(/\s+/)[0];
  return first ? i18n.t("chat:toolOutcome.phrase.run", { name: first }) : i18n.t("chat:toolOutcome.phrase.runCommand");
}

/** Shell words that open a clause whose own words are not a program to name. */
const SHELL_CLAUSES = new Set(["for", "while", "until", "if", "elif", "case", "select", "function"]);

/** Shell words that only set up a program, never the program itself. */
const COMMAND_PREFIXES = new Set(["sudo", "env", "time", "exec", "nohup", "then", "do", "else", "fi", "done"]);

/**
 * The programs a command runs (`git`, `python, pip`), each once and in order,
 * muted after the panel's description: the first word of every part between
 * `&&`, `||`, `;`, `|` and new lines, past env assignments and `cd`.
 */
export function commandPrograms(command: string): string[] {
  const found: string[] = [];
  // A heredoc's body is the program's input, not commands (cut, too, while it still streams).
  const shell = command
    .replace(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\s*\1[ \t]*(?=\n|$)/g, "")
    .replace(/<<-?\s*['"]?\w+['"]?[^\n]*\n[\s\S]*$/, "")
    // A quoted argument is never a command, whatever `|` or `;` it holds (`grep 'A|B'`).
    .replace(/'[^'\n]*'|"(?:\\.|[^"\\\n])*"/g, "''");
  for (const part of shell.split(/&&|\|\||;|\||\n/)) {
    const words = part.trim().split(/\s+/).filter(Boolean);
    // A change of folder runs nothing; a loop or test header (`for i in …`) is shell, not a program.
    if (words[0] === "cd" || SHELL_CLAUSES.has(words[0] ?? "")) continue;
    const program = words.find((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) && !COMMAND_PREFIXES.has(word));
    if (!program) continue;
    const name = basename(program.replace(/^["'(]+|["')]+$/g, ""));
    if (name && /^[\w.+-]+$/.test(name) && !found.includes(name)) found.push(name);
  }
  return found;
}

/** The step title of a command: the agent's `description`, else the phrase, capitalised. */
export function executeTitle(args: ToolArgs | null): string {
  const what = str(args, "description").trim() || commandPhrase(str(args, "command"));
  return what.charAt(0).toUpperCase() + what.slice(1);
}

export type ExecuteStatusTone = "ok" | "fail" | "warn" | "busy" | "muted";

type ExecuteOutcome = {
  stdout: string;
  stderr: string;
  /** Notes the sandbox appended (files written back, the output cut), without brackets. */
  notes: string[];
  /** How it ended, for the panel header (shown unless it is a plain success). */
  status: { tone: ExecuteStatusTone; text: string };
  /** A result too large for the context: where it was saved; the streams are its preview. */
  evicted: { path: string } | null;
};

const KILLED = /^The sandbox stopped this command: (.+?)\.?$/;

/**
 * A sandbox run's outcome for its panel: the streams, the sandbox's notes and
 * the header's status (Success / exit N / Stopped: … / Running… / Needs
 * approval / Declined / Didn't run). A result saved to a file because
 * it was too large is read from its head/tail preview — the model's
 * instructions about reading it in parts are dropped.
 */
export function executeOutcome(tool: TimelineToolExecution): ExecuteOutcome {
  const quiet = (tone: ExecuteStatusTone, text: string, stderr = ""): ExecuteOutcome => ({
    stdout: "",
    stderr,
    notes: [],
    status: { tone, text },
    evicted: null,
  });
  if (tool.approval?.status === "rejected") return quiet("muted", i18n.t("chat:toolOutcome.status.declined"));
  if (tool.state === "input-streaming" || tool.state === "input-available") {
    const pending = tool.approval?.status === "pending";
    return quiet(pending ? "warn" : "busy", pending ? i18n.t("chat:toolOutcome.status.needsApproval") : i18n.t("chat:toolOutcome.status.running"));
  }
  // The runner never ran it: its error is the output.
  if (tool.state === "output-error") return quiet("fail", i18n.t("chat:toolOutcome.status.didntRun"), (tool.result ?? "").trim());
  const result = tool.result ?? "";
  const evicted = parseEvictedToolResult(result);
  const source = evicted ? evicted.preview : result;
  // An evicted preview carries the exit line first; anywhere, it is read the same.
  const exitMatch = /\[Command (?:succeeded|failed) with exit code (-?\d+)\]/.exec(source);
  const parsed = parseCommandOutput(source);
  const exit = exitMatch ? Number(exitMatch[1]) : parsed?.exitCode;
  const notes: string[] = [];
  let killed: string | null = null;
  const body = (parsed?.output ?? source)
    .split("\n")
    .filter((line) => {
      const note = /^\[(.+)\]$/.exec(line.trim());
      if (!note || line.trim() === "[stderr]") return true;
      const kill = KILLED.exec(note[1]);
      if (kill) killed = kill[1];
      else if (!/^Command (succeeded|failed)/.test(note[1])) {
        notes.push(note[1].replace(/\.$/, "").replace(/\/conversation\/output\//g, ""));
      }
      return false;
    })
    .map((line) =>
      line.replace(/^\.\.\. \[(\d+) lines truncated\] \.\.\.$/, (_all, count: string) =>
        i18n.t("chat:toolOutcome.status.linesHidden", { n: Number(count) }),
      ),
    )
    .join("\n");
  if (parsed?.truncated) notes.push(i18n.t("chat:toolOutcome.status.outputCut"));
  const streams = splitCommandStreams(body);
  // Assigned inside the filter callback, which control-flow narrowing cannot see.
  const stopped = killed as string | null;
  const status: ExecuteOutcome["status"] = stopped
    ? { tone: "warn", text: i18n.t("chat:toolOutcome.status.stopped", { reason: stopped.replace(/^it ran past its /, "") }) }
    : exit === undefined
      ? { tone: "muted", text: i18n.t("chat:toolOutcome.status.noExit") }
      : exit === 0
        ? { tone: "ok", text: i18n.t("chat:toolOutcome.status.success") }
        : { tone: "fail", text: i18n.t("chat:toolOutcome.status.exit", { code: exit }) };
  return { stdout: streams.stdout, stderr: streams.stderr, notes, status, evicted: evicted ? { path: evicted.path } : null };
}
