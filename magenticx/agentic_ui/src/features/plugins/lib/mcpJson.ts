import { Minus, Pencil, Plus, type LucideIcon } from "lucide-react";

import { i18n } from "@/shared/lib/i18n";
import type { CodeToken, McpConfigChange, McpJsonCheck } from "@/shared/lib/types";

/**
 * The `mcp.json` view's client-side pieces (plan 46 §4.5): just enough JSON
 * colouring for the read-only view and the as-you-type validity check of
 * the editor.
 *
 * Nothing here interprets the file: what a server entry means, which
 * spellings are accepted, which keys become variables — that is the bridge's
 * preview (`POST …/config/preview`). The editor only says whether the text
 * is JSON at all, and where it stops being JSON.
 */

/** Strings, numbers and literals, structural characters, and everything else. */
const JSON_TOKEN = /("(?:[^"\\]|\\.)*"?)|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])|(\s+)|([^\s"{}[\],:]+)/g;

/**
 * One line's tokens. A string followed by a colon is a key. It colours and
 * never parses: a broken line still shows every character it has.
 */
export function tokenizeJsonLine(line: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  for (const match of line.matchAll(JSON_TOKEN)) {
    const [text, string, number, literal, punct] = match;
    if (string !== undefined) {
      const rest = line.slice((match.index ?? 0) + text.length);
      tokens.push({ text, kind: /^\s*:/.test(rest) ? "key" : "string" });
    } else if (number !== undefined || literal !== undefined) {
      tokens.push({ text, kind: "scalar" });
    } else if (punct !== undefined) {
      tokens.push({ text, kind: "punct" });
    } else {
      tokens.push({ text, kind: "text" });
    }
  }
  return tokens;
}

/** Every line's tokens. */
export const tokenizeJson = (text: string): CodeToken[][] =>
  text.replace(/\n$/, "").split("\n").map(tokenizeJsonLine);

/** 1-based line and column of a character offset. */
function lineAndColumn(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, Math.max(0, Math.min(offset, text.length)));
  const lines = before.split("\n");
  return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

/** Where a JSON text stops being JSON, and what was expected there. */
type JsonFault = { offset: number; message: string };

/**
 * Find the first fault in a text `JSON.parse` refused. A small scanner of
 * its own, because the engines' own messages differ (and the newest V8 one
 * names no position at all, quoting a slice of the text instead — which may
 * hold a pasted key, so it is never shown).
 */
function findJsonFault(text: string): JsonFault {
  let i = 0;
  const fault = (message: string): JsonFault => ({ offset: i, message });
  const space = () => {
    while (i < text.length && /\s/.test(text[i])) i += 1;
  };
  const string = (): JsonFault | null => {
    i += 1; // the opening quote
    while (i < text.length) {
      const ch = text[i];
      if (ch === '"') {
        i += 1;
        return null;
      }
      if (ch === "\n") return fault("A string can't run past the end of its line.");
      i += ch === "\\" ? 2 : 1;
    }
    return fault("A string is missing its closing quote.");
  };
  const value = (): JsonFault | null => {
    space();
    const ch = text[i];
    if (ch === "{") {
      i += 1;
      space();
      if (text[i] === "}") {
        i += 1;
        return null;
      }
      for (;;) {
        space();
        if (text[i] !== '"') return fault(i18n.t("plugins:json.errors.expectedName"));
        const key = string();
        if (key) return key;
        space();
        if (text[i] !== ":") return fault(i18n.t("plugins:json.errors.expectedColon"));
        i += 1;
        const inner = value();
        if (inner) return inner;
        space();
        if (text[i] === ",") {
          i += 1;
          space();
          if (text[i] === "}") return fault(i18n.t("plugins:json.errors.commaBeforeBrace"));
          continue;
        }
        if (text[i] === "}") {
          i += 1;
          return null;
        }
        return fault(i18n.t("plugins:json.errors.expectedCommaOrBrace"));
      }
    }
    if (ch === "[") {
      i += 1;
      space();
      if (text[i] === "]") {
        i += 1;
        return null;
      }
      for (;;) {
        const inner = value();
        if (inner) return inner;
        space();
        if (text[i] === ",") {
          i += 1;
          space();
          if (text[i] === "]") return fault(i18n.t("plugins:json.errors.commaBeforeBracket"));
          continue;
        }
        if (text[i] === "]") {
          i += 1;
          return null;
        }
        return fault(i18n.t("plugins:json.errors.expectedCommaOrBracket"));
      }
    }
    if (ch === '"') return string();
    const literal = /^(-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?|true|false|null)/.exec(text.slice(i));
    if (literal) {
      i += literal[0].length;
      return null;
    }
    return fault(i >= text.length ? i18n.t("plugins:json.errors.endsEarly") : i18n.t("plugins:json.errors.expectedValue"));
  };
  const first = value();
  if (first) return first;
  space();
  return i < text.length ? fault(i18n.t("plugins:json.errors.trailingText")) : fault(i18n.t("plugins:json.errors.invalid"));
}

/** Whether `text` is a JSON object, and if not, the line and column it breaks on. */
export function checkJson(text: string): McpJsonCheck {
  if (!text.trim()) return { ok: false, message: i18n.t("plugins:json.errors.empty"), line: null, column: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const { offset, message } = findJsonFault(text);
    return { ok: false, message, ...lineAndColumn(text, offset) };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      message: i18n.t("plugins:json.errors.notObject"),
      line: 1,
      column: 1,
    };
  }
  return { ok: true };
}


/** How the review shows each kind of change: its word, its icon, its tint (text says it too). */
export const MCP_CHANGE_ACTION: Record<
  McpConfigChange["action"],
  { labelKey: `json.changes.${McpConfigChange["action"]}`; Icon: LucideIcon; tone: string }
> = {
  add: { labelKey: "json.changes.add", Icon: Plus, tone: "bg-success/10 text-success" },
  change: { labelKey: "json.changes.change", Icon: Pencil, tone: "bg-primary/10 text-primary" },
  remove: { labelKey: "json.changes.remove", Icon: Minus, tone: "bg-destructive/10 text-destructive" },
};
