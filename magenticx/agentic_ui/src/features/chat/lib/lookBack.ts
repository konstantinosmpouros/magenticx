/**
 * What a step says when the agent looks at what was said earlier in this chat,
 * in the part a compaction folded away (`look_back`).
 *
 * Its result is the quotes it found: who said it, when, and the words. Before
 * that tool the agent read the kept history with `grep` and `read_file`; saved
 * chats still have those steps, and they read the same way, without the path.
 */
export const LOOK_BACK_TOOL = "look_back";

const HISTORY_FOLDER = /^\/?conversation_history(\/|$)/;
const FILE_READS = new Set(["read_file", "grep", "glob", "ls"]);

const field = (value: unknown, key: string): unknown =>
  value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;

/** Whether a file step was a look into this chat's kept history. */
export const isHistoryRead = (name: string, args: unknown): boolean => {
  if (!FILE_READS.has(name)) return false;
  const path = field(args, "file_path") ?? field(args, "path");
  return typeof path === "string" && HISTORY_FOLDER.test(path);
};

const SPEAKERS = ["user", "agent", "note", "tool"] as const;

/** One quote; a tool's result has no words here. */
export type EarlierPassage = { who: (typeof SPEAKERS)[number]; when: string | null; text: string };
export type LookBackResult = { compacted: boolean; passages: EarlierPassage[] };

/** What a `look_back` result found; null while it runs, or for anything else. */
export function parseLookBack(result: string | undefined): LookBackResult | null {
  let data: unknown;
  try {
    data = JSON.parse(result ?? "");
  } catch {
    return null;
  }
  const rows = field(data, "passages");
  if (!Array.isArray(rows)) return null;
  const passages = rows.flatMap((row): EarlierPassage[] => {
    const who = SPEAKERS.find((speaker) => speaker === field(row, "who"));
    const [when, text] = [field(row, "when"), field(row, "text")];
    const words = typeof text === "string" ? text.trim() : "";
    // A message that only called a tool has nothing to quote: a name over nothing.
    if (!who || (!words && who !== "tool")) return [];
    const known = typeof when === "string" && !Number.isNaN(Date.parse(when));
    return [{ who, when: known ? when : null, text: words }];
  });
  return { compacted: field(data, "compacted") !== false, passages };
}
