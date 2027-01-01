/**
 * The agent's tools for the user's own conversations (plan 57): one starts a
 * conversation nested under this one, the others list, rename, pin and archive.
 * What a call is about in words, for its approval card and its step alike, and
 * what it gave back (`harness/tools/conversations/tool.py`). Pure.
 */
import { i18n } from "@/shared/lib/i18n";

export const START_CONVERSATION_TOOL = "start_conversation";
export const LIST_CONVERSATIONS_TOOL = "list_conversations";
export const RENAME_CONVERSATIONS_TOOL = "rename_conversations";
export const PIN_CONVERSATIONS_TOOL = "pin_conversations";
export const ARCHIVE_CONVERSATIONS_TOOL = "archive_conversations";

const CHANGE_TOOLS = new Set([RENAME_CONVERSATIONS_TOOL, PIN_CONVERSATIONS_TOOL, ARCHIVE_CONVERSATIONS_TOOL]);
export const isConversationChange = (name: string): boolean => CHANGE_TOOLS.has(name);

type Args = Record<string, unknown>;

const asRecord = (value: unknown): Args | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Args) : null;
export const word = (record: Args | null, key: string): string =>
  typeof record?.[key] === "string" ? (record[key] as string).trim() : "";
export const records = (value: unknown): Args[] =>
  Array.isArray(value) ? value.map(asRecord).filter((item): item is Args => item !== null) : [];

export type NamedConversation = { id: string; title: string; newTitle?: string };

/** The conversations a change names, with their new title for a rename. */
export const namedConversations = (args: Args | null): NamedConversation[] =>
  records(args?.conversations).map((item) => ({
    id: word(item, "id"),
    title: word(item, "title") || i18n.t("chat:conversationRow.untitled"),
    ...(word(item, "new_title") ? { newTitle: word(item, "new_title") } : {}),
  }));

type Change = "rename" | "pin" | "unpin" | "archive" | "unarchive";

const changeOf = (tool: string, args: Args | null): Change =>
  tool === RENAME_CONVERSATIONS_TOOL
    ? "rename"
    : tool === PIN_CONVERSATIONS_TOOL
      ? args?.pinned === false ? "unpin" : "pin"
      : args?.archived === false ? "unarchive" : "archive";

/** A call as one ask: the verb, and the one title or words it is about ("Archive 3 conversations", "Pin" + title). */
export function conversationAsk(tool: string, args: Args | null): { verb: string; subject?: string } {
  if (tool === START_CONVERSATION_TOOL) {
    return { verb: i18n.t("chat:conversationTools.start"), subject: word(args, "title") || undefined };
  }
  if (tool === LIST_CONVERSATIONS_TOOL) {
    const words = word(args, "words") || word(args, "agent");
    if (words) return { verb: i18n.t("chat:conversationTools.listFor"), subject: words };
    return { verb: i18n.t(args?.archived === true ? "chat:conversationTools.listArchived" : "chat:conversationTools.list") };
  }
  const change = changeOf(tool, args);
  const named = namedConversations(args);
  return named.length === 1
    ? { verb: i18n.t(`chat:conversationTools.one.${change}`), subject: named[0].title }
    : { verb: i18n.t(`chat:conversationTools.many.${change}`, { count: named.length }) };
}

export const quotedTitle = (title: string): string => i18n.t("chat:conversationTools.quoted", { title });

/** The step's title; null while the call names nothing yet. */
export function conversationToolTitle(tool: string, args: Args | null): string | null {
  if (!args || (isConversationChange(tool) && !namedConversations(args).length)) return null;
  const { verb, subject } = conversationAsk(tool, args);
  return subject ? `${verb} ${quotedTitle(subject)}` : verb;
}

/** A result that is a JSON object, as the tools that change something give it; null for anything else. */
export const resultRecord = (result: string | undefined): Args | null => {
  if (!result?.trim().startsWith("{")) return null;
  try {
    return asRecord(JSON.parse(result));
  } catch {
    return null;
  }
};

/** Why the backend refused the call; null when it did not. */
export const conversationToolError = (result: string | undefined): string | null => {
  const record = resultRecord(result);
  return record?.status === "error" ? word(record, "error") || i18n.t("chat:toolOutcome.itFailed") : null;
};

/** The conversation a call started; null for anything else. */
export function parseStartedConversation(result: string | undefined): { id: string; title: string } | null {
  const record = resultRecord(result);
  const id = word(record, "conversation_id");
  return record?.status === "started" && id ? { id, title: word(record, "title") } : null;
}

export type ConversationChange = {
  done: { id: string; title: string; was?: string }[];
  skipped: { id: string; title: string; reason: string }[];
};

/** What a change did, and what it left alone and why; null for anything else. */
export function parseConversationChange(result: string | undefined): ConversationChange | null {
  const record = resultRecord(result);
  if (record?.status !== "done" && record?.status !== "nothing_changed") return null;
  return {
    done: records(record.done).map((item) => ({
      id: word(item, "id"),
      title: word(item, "title"),
      ...(word(item, "was") ? { was: word(item, "was") } : {}),
    })),
    skipped: records(record.skipped).map((item) => ({
      id: word(item, "id"),
      title: word(item, "title"),
      reason: word(item, "reason"),
    })),
  };
}

export type ListedConversation = { id: string; title: string; lastUsed: string | null };

const LIST_LINE = /^- (\S+) \| (.*) \| last used (\d{4}-\d{2}-\d{2})?/;

/** `list_conversations`'s text: how many there are, and this page's lines; null for anything else. */
export function parseConversationList(result: string | undefined): { total: number; rows: ListedConversation[] } | null {
  const text = result?.trim() ?? "";
  if (text === "No conversations found.") return { total: 0, rows: [] };
  const total = /^(\d+) conversations, page /.exec(text);
  if (!total) return null;
  const rows = text.split("\n").flatMap((line) => {
    const match = LIST_LINE.exec(line);
    return match ? [{ id: match[1], title: match[2], lastUsed: match[3] ?? null }] : [];
  });
  return { total: Number(total[1]), rows };
}
