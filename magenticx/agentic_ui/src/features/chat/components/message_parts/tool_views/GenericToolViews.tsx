/**
 * Any tool with no view of its own — an MCP server's, mostly: its arguments as
 * a compact label/value list (MCP) or labelled rows, and its result as rows / a
 * tree (JSON), image tiles or plain text. Never a JSON box. Written for this
 * app around its JsonResultView and HitlActionSummary rows.
 */
import type { ReactNode } from "react";

import { ToolOutput } from "@/shared/ui/ai-elements/tool";
import { parseEvictedToolResult } from "@/shared/lib/evictedToolResult";
import { parseToolResultImages } from "@/shared/lib/schemas";
import type { TimelineToolExecution } from "@/shared/lib/types";
import { argFields } from "@/features/chat/lib/approvalPresentation";
import { humaniseName, toolTitle, type ToolArgs } from "@/features/chat/lib/toolPresentation";
import { ScrollClip } from "@/features/chat/components/ScrollClip";
import { HitlActionSummary } from "../HitlActionSummary";
import { UnknownToolResult } from "../JsonResultView";
import { EvictedView } from "./FileParts";

/** The arguments an MCP step's note (its query or page) already says. */
const META_KEYS = new Set(["query", "url", "urls"]);

/** `**bold**` and `` `code` `` inside a short value, drawn rather than shown with their markers. */
const inlineMarkdown = (text: string): ReactNode =>
  text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part, index) =>
    /^\*\*[^*]+\*\*$/.test(part) ? (
      <strong key={index} className="font-semibold">
        {part.slice(2, -2)}
      </strong>
    ) : /^`[^`]+`$/.test(part) ? (
      <code key={index} className="rounded bg-muted px-1 text-[11px]">
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    ),
  );

/** An MCP call's arguments, minus what its title says, as a compact two-column list: label, value. */
export function McpArgNote({ args, skipMeta }: { args: ToolArgs | null; skipMeta: boolean }) {
  if (!args) return null;
  const parts = Object.entries(args).flatMap(([key, value]) => {
    if ((skipMeta && META_KEYS.has(key)) || value === null || value === undefined || value === "") return [];
    const shown = Array.isArray(value)
      ? value.filter((item) => typeof item !== "object").join(", ")
      : typeof value === "object"
        ? ""
        : String(value);
    if (!shown) return [];
    return [{ key: humaniseName(key).toLowerCase(), value: shown.length > 60 ? `${shown.slice(0, 59)}…` : shown }];
  });
  if (!parts.length) return null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
      {parts.map((part) => (
        <div key={part.key} className="contents">
          <dt className="text-muted-foreground first-letter:uppercase">{part.key}</dt>
          <dd className="min-w-0 truncate text-foreground" title={part.value}>
            {inlineMarkdown(part.value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A nested value as plain "key: value" lines — the step never shows a JSON box. */
const plainLines = (json: string): string => {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return json;
  }
  if (!value || typeof value !== "object") return String(value);
  const entries = Array.isArray(value) ? value.map((item, index) => [String(index + 1), item] as const) : Object.entries(value);
  return entries
    .map(([key, item]) => {
      const shown =
        item && typeof item === "object"
          ? Array.isArray(item) && item.every((part) => typeof part !== "object")
            ? item.join(", ")
            : "…"
          : String(item);
      return `${humaniseName(key)}: ${shown}`;
    })
    .join("\n");
};

/** Any other tool's arguments as labelled rows, as the approval card shows them; nested values as lines. */
export function ArgRows({ args }: { args: ToolArgs | null }) {
  const fields = (args ? argFields(args) : []).map((field) =>
    field.kind === "code" && field.language === "json" ? { kind: "prose" as const, label: field.label, value: plainLines(field.value) } : field,
  );
  return fields.length ? <HitlActionSummary summary={{ title: "", fields }} /> : null;
}

/** A result as rows / a tree (JSON), an image, or readable text. */
export function ReadableResult({ tool }: { tool: TimelineToolExecution }) {
  const result = tool.result ?? "";
  if (!result.trim()) return null;
  const evicted = parseEvictedToolResult(result);
  if (evicted) return <EvictedView path={evicted.path} preview={evicted.preview} />;
  if (parseToolResultImages(result).length) return <ToolOutput output={result} bare />;
  return (
    <UnknownToolResult
      tool={tool}
      fallback={
        <ScrollClip label={toolTitle(tool.name, null)}>
          <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground/90">{result}</p>
        </ScrollClip>
      }
    />
  );
}
