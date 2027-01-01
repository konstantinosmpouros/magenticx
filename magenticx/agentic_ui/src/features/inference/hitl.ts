import type {
  AskUserAnswer,
  AskUserQuestion,
  TimelineHitlApproval,
} from "@/shared/lib/types";

import { AskUserAnswerSchema, AskUserPayloadSchema, AskUserQuestionSchema } from "./agui";

/**
 * One gated tool call from a LangChain HITL interrupt, as the approval UI needs
 * it: the tool's name, its arguments as the structured value the model produced
 * (never a stringified copy), and the request's description.
 */
export type HitlActionRequest = {
  toolName?: string;
  args?: unknown;
  description?: string;
};

// The text LangChain's HumanInTheLoopMiddleware writes when a gate carries no
// description of its own: `${prefix}\n\nTool: ${name}\nArgs: ${args}`, where
// `args` is a Python repr. It restates the tool name and arguments the UI
// already shows properly, so it is recognised and dropped; any other text is a
// description an agent chose to write and is kept.
const GENERIC_DESCRIPTION_PREFIX = "Tool execution requires approval";

export const isGenericHitlDescription = (description: string | undefined): boolean => {
  const text = description?.trim() ?? "";
  if (!text) return true;
  if (!text.startsWith(GENERIC_DESCRIPTION_PREFIX)) return false;
  const rest = text.slice(GENERIC_DESCRIPTION_PREFIX.length).trim();
  return rest === "" || rest.startsWith("Tool:");
};

/**
 * What a connector's call is about, read by the backend from the service itself
 * (agents' `utils/mcp_items.py`): the email a delete names only by its id.
 * `arg` is the argument that carries that id.
 */
export type HitlItem = {
  kind: "email" | "draft" | "event" | "file";
  arg: string;
  title: string;
  from: string;
  to: string;
  /** An ISO date (a whole day), or a date and time with its offset. */
  when: string;
};

const ITEM_KINDS: readonly string[] = ["email", "draft", "event", "file"];

/**
 * What the backend itself read about a call, the JSON on the last line of a
 * generic description under `name`. Never the model's words: its arguments are
 * not in such a description.
 */
export const hitlFacts = (description: string | undefined, name: string): Record<string, unknown> | null => {
  if (!description || !isGenericHitlDescription(description)) return null;
  const text = description.trim();
  const last = text.slice(text.lastIndexOf("\n") + 1);
  if (!last.startsWith(`${name}: {`)) return null;
  try {
    return JSON.parse(last.slice(name.length + 2)) as Record<string, unknown>;
  } catch {
    return null;
  }
};

/** The item a generic description names; null when none was read. */
export const hitlItem = (description: string | undefined): HitlItem | null => {
  const raw = hitlFacts(description, "Item");
  if (!raw || typeof raw.kind !== "string" || !ITEM_KINDS.includes(raw.kind)) return null;
  const text = (key: string) => (typeof raw[key] === "string" ? (raw[key] as string) : "");
  return {
    kind: raw.kind as HitlItem["kind"],
    arg: text("arg"),
    title: text("title"),
    from: text("from"),
    to: text("to"),
    when: text("when"),
  };
};

const readActionRequest = (request: unknown): HitlActionRequest => {
  if (!request || typeof request !== "object") return {};
  const r = request as Record<string, unknown>;
  const toolName =
    typeof r.action === "string" ? r.action : typeof r.name === "string" ? r.name : undefined;
  const description = typeof r.description === "string" ? r.description.trim() : undefined;
  return { toolName, args: r.args ?? undefined, description };
};

/**
 * The action requests of a HITL interrupt, in order. `content` is the wrapped
 * interrupt {id, value: {action_requests: [{action|name, args, description}],
 * review_configs}} — shapes vary across agents, so every access is defensive.
 * Empty for a payload that is not a tool-approval interrupt.
 */
export const hitlActionRequests = (content: unknown): HitlActionRequest[] => {
  if (!content || typeof content !== "object") return [];
  const wrapped = (content as Record<string, unknown>).value ?? content;
  if (!wrapped || typeof wrapped !== "object") return [];
  const requests = (wrapped as Record<string, unknown>).action_requests;
  return Array.isArray(requests) ? requests.map(readActionRequest) : [];
};

/** Opens the entry of an action's `allowed_decisions` that offers to allow its tool for the chat. */
const CHAT_ALLOW_PREFIX = "allow_for_chat:";

const offeredChatAllow = (config: unknown): string | undefined => {
  const decisions = (config as { allowed_decisions?: unknown } | null)?.allowed_decisions;
  if (!Array.isArray(decisions)) return undefined;
  return decisions.find((entry): entry is string => typeof entry === "string" && entry.startsWith(CHAT_ALLOW_PREFIX));
};

/**
 * Whether an approval offers "Allow for this chat": every one of its actions is
 * the same tool, and one the backend lets the chat allow. The bridge checks the
 * same again; an older approval offers nothing.
 */
export const canAllowForChat = (content: unknown): boolean => {
  const count = hitlActionRequests(content).length;
  const wrapped = ((content as Record<string, unknown> | null)?.value ?? content) as { review_configs?: unknown } | null;
  const configs = wrapped?.review_configs;
  if (!count || !Array.isArray(configs) || configs.length !== count) return false;
  const offers = new Set(configs.map(offeredChatAllow));
  return offers.size === 1 && !offers.has(undefined);
};

/** The calls that start a sub-agent: once approved, its card in the chat is the record. */
export const AGENT_STARTS: ReadonlySet<string | undefined> = new Set(["start_async_task", "task"]);

/**
 * The actions a resolved approval still has to tell in the chat, by their place
 * in the request: all but the sub-agents it let start, which show themselves.
 * One that was refused has no card, so it stays, until its own step tells it.
 */
export const actionsToTell = (approval: TimelineHitlApproval): number[] => {
  const requests = hitlActionRequests(approval.content);
  const places = requests.map((_, index) => index);
  if (approval.status === "pending") return places;
  return places.filter(
    (index) =>
      !approval.toldByStep?.includes(index) &&
      (!AGENT_STARTS.has(requests[index].toolName) ||
        (approval.decisions?.[index]?.status ?? approval.status) === "rejected"),
  );
};

/** Whether an approval's record would only repeat what the sub-agents' cards and steps say. */
export const isToldElsewhere = (approval: TimelineHitlApproval): boolean =>
  !approval.questions && hitlActionRequests(approval.content).length > 0 && !actionsToTell(approval).length;

// ------------------------------------------------------
// ask_user — the agent's clarifying questions
// ------------------------------------------------------

/** At most this many questions (Deep research asks up to 3 of its own plus depth and format, plan 06), and this many suggested answers per question. */
const ASK_USER_MAX_QUESTIONS = 5;
const ASK_USER_MAX_OPTIONS = 6;

// The interrupt's value: `content` is the wrapped interrupt {id, value}, or the
// value itself.
const askUserPayload = (content: unknown) => {
  if (!content || typeof content !== "object") return null;
  const wrapped = (content as Record<string, unknown>).value ?? content;
  const parsed = AskUserPayloadSchema.safeParse(wrapped);
  return parsed.success ? parsed.data : null;
};

/** Whether a HITL interrupt is the agent asking the user questions (`ask_user`), not a tool approval. */
export const isAskUserInterrupt = (content: unknown): boolean => askUserPayload(content) !== null;

const optionText = (option: unknown): string =>
  typeof option === "string" ? option.trim() : typeof option === "number" ? String(option) : "";

/**
 * The questions of an `ask_user` interrupt, cleaned up: text trimmed, empty
 * questions and options dropped, repeated options folded, counts capped, and a
 * missing id filled in by position (`q1`, `q2`, …). Empty for any other interrupt.
 */
export const askUserQuestions = (content: unknown): AskUserQuestion[] => {
  const payload = askUserPayload(content);
  if (!payload?.questions) return [];
  const questions: AskUserQuestion[] = [];
  const ids = new Set<string>();
  for (const entry of payload.questions) {
    if (questions.length >= ASK_USER_MAX_QUESTIONS) break;
    const parsed = AskUserQuestionSchema.safeParse(entry);
    if (!parsed.success) continue;
    const question = parsed.data.question.trim();
    if (!question) continue;
    const options = [...new Set((parsed.data.options ?? []).map(optionText).filter(Boolean))].slice(
      0,
      ASK_USER_MAX_OPTIONS,
    );
    const rawId = parsed.data.id == null ? "" : String(parsed.data.id).trim();
    const id = rawId && !ids.has(rawId) ? rawId : `q${questions.length + 1}`;
    ids.add(id);
    // "Pick several" means nothing without options to pick from.
    questions.push({
      id,
      question,
      options,
      multiple: Boolean(parsed.data.multiple) && options.length > 0,
      required: parsed.data.required === true,
    });
  }
  return questions;
};

/**
 * The `answers` of a resolved `ask_user` interrupt (BRIDGE_HITL_RESOLVED's
 * value), in the shape the resume sent. Undefined when there are none — a
 * skip, a tool approval, or a bridge that does not echo them.
 */
export const askUserAnswers = (raw: unknown): AskUserAnswer[] | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const answers: AskUserAnswer[] = [];
  for (const entry of raw) {
    const parsed = AskUserAnswerSchema.safeParse(entry);
    if (!parsed.success) continue;
    answers.push({
      id: String(parsed.data.id),
      selected: (parsed.data.selected ?? []).map(optionText).filter(Boolean),
      text: (parsed.data.text ?? "").trim(),
    });
  }
  return answers.length ? answers : undefined;
};

/** Whether an answer says anything — an option picked or words written. */
export const isAskUserAnswered = (answer: AskUserAnswer | undefined): boolean =>
  Boolean(answer && (answer.selected.length > 0 || answer.text.trim()));
