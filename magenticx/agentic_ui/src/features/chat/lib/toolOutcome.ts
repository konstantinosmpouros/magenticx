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
import { partialToolArgs } from "@/shared/lib/partialToolArgs";
import type { TimelineToolExecution } from "@/shared/lib/types";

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

/**
 * The live title of a `write_file` whose arguments still stream ("Writing
 * summary.md…"), read from the partial arguments; null for any other tool,
 * whose title falls back to its label until its arguments are complete.
 */
export function streamingToolTitle(name: string, argsText: string): string | null {
  if (name !== "write_file") return null;
  const { values, closed } = partialToolArgs(argsText);
  return `Writing ${closed.has("file_path") ? basename(values.file_path) : "a file"}…`;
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
  if (tool.state === "output-error") return result || "it failed";
  if (tool.state !== "output-available") return null;
  switch (tool.name) {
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
export const firstSentence = (text: string): string => {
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
  if (/^File '.+' not found$/.test(text)) return "file not found";
  if (/^String not found in file/.test(text)) return "the text to replace isn't in the file any more";
  if (/permission denied for write on .* deny rule/.test(text)) return "the agent can't write in that folder";
  if ((match = /is not a viewable image \(\.(\w+)\)/.exec(text))) {
    return `${match[1].toUpperCase()} isn't supported (use PNG, JPG, GIF or WebP)`;
  }
  if (/both 'summary' and 'content' are required/.test(text)) return "the memory had no text";
  if (/^Sandbox execution is unavailable/.test(text)) return "the sandbox didn't answer";
  if (/could not enable it/.test(text)) {
    return "created, but not switched on for this agent — enable it in Settings → Agents";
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
    return { lead: `No sub-agent called ${match[1]}`, reason: `available: ${match[2]}` };
  }
  if (/^No tracked task found/.test(text)) return { lead: "That task no longer exists", reason: "" };
  if ((match = /already finished \((\w+)\); nothing to cancel/.exec(text))) {
    return { lead: "It had already finished", reason: match[1] === "success" ? "nothing to stop" : match[1], warn: true };
  }
  if ((match = /^No memory named '(.+?)'/.exec(text))) {
    return { lead: `No memory called “${match[1]}”`, reason: "nothing to forget", warn: true };
  }
  return null;
}

/** "Couldn't read budget.xlsx" — what the step was trying to do. */
export function failureLead(tool: TimelineToolExecution, args: ToolArgs | null, title: string): string {
  const file = basename(str(args, "file_path") || str(args, "path"));
  switch (tool.name) {
    case "read_file":
      return `Couldn't read ${file}`;
    case "write_file":
      return `Couldn't write ${file}`;
    case "edit_file":
      return `Couldn't edit ${file}`;
    case "ls":
      return `Couldn't list ${file || "the folder"}`;
    case "glob":
    case "grep":
      return "Couldn't search";
    case "execute":
      return "Couldn't run the command";
    case "view_image":
      return `Can't preview ${file}`;
    case "remember":
      return "Couldn't save the memory";
    case "forget":
      return "Nothing to forget";
    case "create_skill":
      return isPartialSuccess(tool) ? `Skill “${str(args, "name")}”` : "Couldn't create the skill";
    case "start_async_task":
      return `Couldn't start the ${subagentName(str(args, "subagent_type") || "sub-agent")} sub-agent`;
    case "update_async_task":
      return "Couldn't update the task";
    case "check_async_task":
      return "Couldn't check the task";
    case "cancel_async_task":
      return "Didn't stop the task";
    case "search_past_conversations":
      return "Couldn't search past chats";
    default:
      return `${title} failed`;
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
  if (/timeout/i.test(error)) return "timed out";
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
    if (/(^|\s)(pytest|python -m pytest|npm (run )?test|go test|cargo test)/.test(part)) return "run the tests";
    if (/^(pip|pip3|npm|pnpm|yarn|apt(-get)?) (install|add|i)\b/.test(part)) return "install packages";
    if (/^python3? -\s*<</.test(part) || /^python3? -c/.test(part)) return "run a Python snippet";
    if ((match = /^python3? (\S+\.py)/.exec(part))) return `run ${basename(match[1])}`;
    if ((match = /^(node|bash|sh) (\S+)/.exec(part))) return `run ${basename(match[2])}`;
    if ((match = /^(cat|head|tail|less) (\S+)/.exec(part))) return `show ${basename(match[2])}`;
    if ((match = /^ls\b\s*(-\S+\s*)*(\S+)?/.exec(part))) return `list ${match[2] ? basename(match[2]) : "the files"}`;
    return null;
  };
  const phrases = [...new Set(parts.map(say).filter((phrase): phrase is string => phrase !== null))];
  if (phrases.length) return phrases.slice(0, 2).join(" and ");
  const first = parts[0]?.split(/\s+/)[0];
  return first ? `run ${first}` : "run a command";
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

export type ExecuteOutcome = {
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
  if (tool.approval?.status === "rejected") return quiet("muted", "Declined");
  if (tool.state === "input-streaming" || tool.state === "input-available") {
    return quiet(tool.approval?.status === "pending" ? "warn" : "busy", tool.approval?.status === "pending" ? "Needs approval" : "Running…");
  }
  // The runner never ran it: its error is the output.
  if (tool.state === "output-error") return quiet("fail", "Didn't run", (tool.result ?? "").trim());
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
    .map((line) => line.replace(/^\.\.\. \[(\d+) lines truncated\] \.\.\.$/, "… $1 lines not shown …"))
    .join("\n");
  if (parsed?.truncated) notes.push("Output cut at the size limit");
  const streams = splitCommandStreams(body);
  // Assigned inside the filter callback, which control-flow narrowing cannot see.
  const stopped = killed as string | null;
  const status: ExecuteOutcome["status"] = stopped
    ? { tone: "warn", text: `Stopped: ${stopped.replace(/^it ran past its /, "")}` }
    : exit === undefined
      ? { tone: "muted", text: "No exit code" }
      : exit === 0
        ? { tone: "ok", text: "Success" }
        : { tone: "fail", text: `exit ${exit}` };
  return { stdout: streams.stdout, stderr: streams.stderr, notes, status, evicted: evicted ? { path: evicted.path } : null };
}
