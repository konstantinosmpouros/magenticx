/**
 * The builder's own checks, a mirror of the agents service's write rules
 * (`harness/abstractions/user_agents.py`: `_tree_issues`, `_top_level_issues`,
 * `_file_issues`; the tree limits in `agent_spec.py`).
 *
 * They run on every change, so a problem shows on its node while the user is
 * still looking at it; the server's validate runs too (debounced) and stays the
 * authority — anything only it can know (the model allowlist, the MCP gateway's
 * catalog, reserved slugs) comes from there. Issues use the server's paths
 * (`subagents.0.subagents.1.name`, `files[notes.md]`), so both kinds land on
 * nodes and fields through one mapping (`agentIssues.ts`).
 *
 * The limits are the server's numbers. Changing one here without the server
 * makes the builder either nag about something the server accepts or wave
 * through something it refuses.
 */
import type { AgentDraft, AgentDraftSubAgent, AgentIssue } from "@/shared/lib/types";
import { formatBytes } from "@/shared/lib/i18n/format";
import { PROMPT_FILE, nestedSubagentPromptPath } from "./agentSpec";
import { agentsT, type AgentsT } from "./i18n";

export const MAX_SUBAGENT_DEPTH = 3;
export const MAX_NAME_CHARS = 80;
export const MAX_DESCRIPTION_CHARS = 50;
export const MAX_SUBAGENT_NAME_CHARS = 48;
export const MAX_SUBAGENT_DESCRIPTION_CHARS = 1000;
/** The user's own reference files; the generated prompts don't count against it. */
export const MAX_FILES = 20;
/** The hard ceiling on everything a save stores, the prompts included. */
export const MAX_STORED_FILES = 100;
export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_PROMPT_BYTES = 64 * 1024;
export const MAX_TOTAL_BYTES = 1024 * 1024;
export const MAX_PATH_DEPTH = 3;
export const FILE_EXTENSIONS = [".md", ".txt", ".yaml", ".yml"] as const;
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * One problem, from either checker. `required` marks a field that is merely
 * still empty — shown once the user has touched that field or tried to save, so
 * a blank new agent reads as unfinished rather than wrong.
 */
export type DraftIssue = AgentIssue & {
  source: "client" | "server";
  required?: boolean;
};

export type RuleContext = {
  /** Create or edit: the slug can only collide (and must follow the name) on create. */
  mode: "create" | "edit";
  /** Slugs of the agents this user already has, the one being edited excluded. */
  takenSlugs?: ReadonlySet<string>;
  /** The user's skill pool, when known; null skips the check (the server makes it). */
  skillPool?: ReadonlySet<string> | null;
};

export const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/** A size in the language on screen ("256 kB", "1,5 MB"). */
export { formatBytes };

/** Whether a node at this depth (the main agent is 0) may have sub-agents of its own. */
export const canAddChild = (depth: number): boolean => depth < MAX_SUBAGENT_DEPTH;

/** Every sub-agent at every depth, depth first, with its spec path and names above. */
export function* walkSubagents(
  nodes: AgentDraftSubAgent[],
  prefix = "subagents",
  above: string[] = [],
): Generator<{ node: AgentDraftSubAgent; path: string; names: string[]; depth: number }> {
  for (const [index, node] of nodes.entries()) {
    const path = `${prefix}.${index}`;
    const names = [...above, node.name.trim()];
    yield { node, path, names, depth: names.length };
    yield* walkSubagents(node.subagents ?? [], `${path}.subagents`, names);
  }
}

/** Every file a save writes: the generated prompts, at every depth, then the user's own. */
export const draftFiles = (draft: AgentDraft): Array<{ path: string; content: string; owner: string }> => {
  const files = [{ path: PROMPT_FILE, content: draft.prompt, owner: "prompt" }];
  const seen = new Set([PROMPT_FILE]);
  for (const { node, path, names } of walkSubagents(draft.subagents)) {
    const file = nestedSubagentPromptPath(names);
    if (seen.has(file)) continue;
    seen.add(file);
    files.push({ path: file, content: node.prompt, owner: `${path}.prompt` });
  }
  for (const file of draft.files) {
    if (seen.has(file.path)) continue;
    files.push({ ...file, owner: `files[${file.path}]` });
  }
  return files;
};

/** A prompt's own entry in `draftFiles`: the agent's, or a sub-agent's at any depth. */
const isPrompt = (owner: string): boolean => owner === "prompt" || owner.endsWith(".prompt");

/** The definition's size against the server's quotas, for the Files section's meter:
 *  the user's own files by count (the prompts are not counted), everything by size. */
export const draftUsage = (draft: AgentDraft) => {
  const files = draftFiles(draft);
  return {
    fileCount: files.filter((file) => !isPrompt(file.owner)).length,
    totalBytes: files.reduce((sum, file) => sum + byteLength(file.content), 0),
  };
};

const issue = (
  path: string,
  message: string,
  extra: Partial<DraftIssue> = {},
): DraftIssue => ({ path, message, severity: "error", source: "client", ...extra });

/** The checks on the agent itself: name (and the slug built from it), description, model, instructions. */
function topLevelIssues(draft: AgentDraft, ctx: RuleContext, t: AgentsT): DraftIssue[] {
  const issues: DraftIssue[] = [];
  const name = draft.name.trim();
  if (!name) {
    issues.push(issue("name", t("rules.nameRequired"), { required: true }));
  } else if (name.length > MAX_NAME_CHARS) {
    issues.push(issue("name", t("rules.nameTooLong", { max: MAX_NAME_CHARS })));
  } else if (!draft.slug) {
    // A name in a non-Latin script leaves nothing to build an identifier from.
    issues.push(issue("name", t("rules.nameNoLatin")));
  } else if (!SLUG_RE.test(draft.slug)) {
    issues.push(issue("name", t("rules.slugShape")));
  } else if (ctx.mode === "create" && ctx.takenSlugs?.has(draft.slug)) {
    issues.push(issue("name", t("rules.nameTaken")));
  }
  if (draft.description.length > MAX_DESCRIPTION_CHARS) {
    issues.push(issue("description", t("rules.descriptionTooLong", { max: MAX_DESCRIPTION_CHARS })));
  }
  if (!draft.model) {
    issues.push(issue("model", t("rules.modelRequired"), { required: true }));
  }
  if (!draft.prompt.trim()) {
    issues.push(issue("prompt", t("rules.promptRequired"), { required: true }));
  }
  return issues;
}

/**
 * The team's rules, per node: at most three levels, a name in the slug's shape,
 * unique among its siblings and not repeated down its branch, a description
 * (how the agent above decides to use it), instructions, and tools only
 * narrowing what the agent above it has.
 */
function treeIssues(draft: AgentDraft, t: AgentsT): DraftIssue[] {
  const issues: DraftIssue[] = [];
  const check = (
    nodes: AgentDraftSubAgent[],
    prefix: string,
    allowed: string[],
    above: string[],
    parentLabel: string,
  ) => {
    const depth = above.length + 1;
    const names = nodes.map((node) => node.name.trim());
    nodes.forEach((node, index) => {
      const here = `${prefix}.${index}`;
      const name = names[index];
      if (depth > MAX_SUBAGENT_DEPTH) {
        issues.push(issue(here, t("rules.tooDeep", { depth, max: MAX_SUBAGENT_DEPTH })));
        return;
      }
      if (!name) {
        issues.push(issue(`${here}.name`, t("rules.subNameRequired"), { required: true }));
      } else if (name.length > MAX_SUBAGENT_NAME_CHARS || !SLUG_RE.test(name)) {
        issues.push(issue(`${here}.name`, t("rules.subNameShape", { max: MAX_SUBAGENT_NAME_CHARS })));
      } else if (names.filter((other) => other === name).length > 1) {
        issues.push(issue(`${here}.name`, t("rules.subNameDuplicate", { parent: parentLabel, name })));
      } else if (above.includes(name)) {
        issues.push(issue(`${here}.name`, t("rules.subNameLoop", { name })));
      }
      const description = node.description.trim();
      if (!description) {
        issues.push(issue(`${here}.description`, t("rules.subDescriptionRequired"), { required: true }));
      } else if (description.length > MAX_SUBAGENT_DESCRIPTION_CHARS) {
        issues.push(
          issue(`${here}.description`, t("rules.subDescriptionTooLong", { max: MAX_SUBAGENT_DESCRIPTION_CHARS })),
        );
      }
      if (!node.prompt.trim()) {
        issues.push(issue(`${here}.prompt`, t("rules.subPromptRequired"), { required: true }));
      }
      const extra = node.tools.filter((key) => !allowed.includes(key));
      if (extra.length) {
        issues.push(issue(`${here}.tools`, t("rules.subToolsExtra", { parent: parentLabel, tools: extra.join(", ") })));
      }
      check(
        node.subagents ?? [],
        `${here}.subagents`,
        node.tools.length ? node.tools : allowed,
        [...above, name],
        name ? t("rules.quoted", { name }) : t("rules.thisSubagent"),
      );
    });
  };
  check(draft.subagents, "subagents", draft.tools, [], t("rules.theAgent"));
  return issues;
}

/**
 * The file quotas, exactly as the server counts them: at most MAX_FILES of the
 * user's own files (the prompts are not counted), at most MAX_STORED_FILES in
 * all, and the byte limits over everything a save writes.
 */
function fileIssues(draft: AgentDraft, t: AgentsT): DraftIssue[] {
  const issues: DraftIssue[] = [];
  const files = draftFiles(draft);
  const own = files.filter((file) => !isPrompt(file.owner)).length;
  if (own > MAX_FILES) {
    issues.push(issue("files", t("rules.tooManyFiles", { max: MAX_FILES, count: own })));
  }
  if (files.length > MAX_STORED_FILES) {
    issues.push(issue("files", t("rules.tooManyStored", { max: MAX_STORED_FILES, count: files.length })));
  }
  let total = 0;
  for (const file of files) {
    const size = byteLength(file.content);
    total += size;
    if (size > MAX_FILE_BYTES) {
      issues.push(
        issue(
          file.owner,
          t("rules.fileTooLarge", { path: file.path, size: formatBytes(size), limit: formatBytes(MAX_FILE_BYTES) }),
        ),
      );
    } else if (isPrompt(file.owner) && size > MAX_PROMPT_BYTES) {
      issues.push(
        issue(file.owner, t("rules.promptTooLarge", { size: formatBytes(size), limit: formatBytes(MAX_PROMPT_BYTES) })),
      );
    }
  }
  if (total > MAX_TOTAL_BYTES) {
    issues.push(
      issue("files", t("rules.totalTooLarge", { size: formatBytes(total), limit: formatBytes(MAX_TOTAL_BYTES) })),
    );
  }
  return issues;
}

function skillIssues(draft: AgentDraft, ctx: RuleContext, t: AgentsT): DraftIssue[] {
  const pool = ctx.skillPool;
  if (!pool) return [];
  return draft.skills.flatMap((name, index) =>
    pool.has(name)
      ? []
      : [issue(`skills.${index}`, t("rules.skillMissing", { name }))],
  );
}

/**
 * Every problem the builder can see on its own, in the order the page reads,
 * worded in the language of `t` (the "agents" translator; the one on screen by default).
 */
export function checkDraft(draft: AgentDraft, ctx: RuleContext, t: AgentsT = agentsT()): DraftIssue[] {
  return [
    ...topLevelIssues(draft, ctx, t),
    ...skillIssues(draft, ctx, t),
    ...fileIssues(draft, t),
    ...treeIssues(draft, t),
  ];
}

/**
 * Normalise a user-typed or uploaded reference-file path, or return null if it
 * can't be one. The server's `_validate_relpath` rules: relative, no traversal
 * or dot-segments, at most three folders deep.
 */
export const normaliseFilePath = (raw: string): string | null => {
  const parts = raw
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .map((seg) => seg.trim())
    .filter((seg) => seg && seg !== ".");
  if (!parts.length || parts.length > MAX_PATH_DEPTH) return null;
  if (parts.some((seg) => seg === ".." || seg.startsWith("."))) return null;
  return parts.join("/");
};

export const extensionOf = (path: string): string => {
  const base = path.split("/").pop() ?? path;
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot).toLowerCase() : "";
};

export const isAllowedFile = (path: string): boolean =>
  (FILE_EXTENSIONS as readonly string[]).includes(extensionOf(path));
