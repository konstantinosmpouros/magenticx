/**
 * A tool result the UI has no dedicated view for (any MCP server's tool). JSON:
 * a list of records as one row each — its name as a link, a line about it, a
 * few facts, and every field one click away — and anything else as a readable
 * label / value tree. Never a JSON blob, also when the bridge cut the result
 * mid-way (`parseJsonResult` repairs it; the note says it was cut). Text — most
 * MCP servers answer in Markdown — as a Markdown preview.
 *
 * Written here rather than from a shadcn / AI Elements part: none renders an
 * arbitrary record list. Rows are a plain list with a disclosure button.
 *
 * The content is untrusted: no HTML, no images, and links are http(s) only,
 * opened in a new tab with `noopener noreferrer nofollow`.
 */
import { formatNumber } from "@/shared/lib/i18n/format";
import { useTranslation } from "react-i18next";
import { useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChevronDown } from "lucide-react";

import { PAYLOAD_PANE } from "@/shared/ui/ai-elements/tool";
import { parseEvictedToolResult } from "@/shared/lib/evictedToolResult";
import { parseToolResultImages } from "@/shared/lib/schemas";
import type { TimelineToolExecution } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import {
  findRecordList,
  parseJsonResult,
  recordRow,
  type JsonRecord,
  type RecordList,
} from "@/features/chat/lib/jsonResult";
import { safeHttpUrl } from "@/features/chat/lib/mcpToolPresentation";

const PANE = cn("min-w-0 rounded-md bg-muted/50 text-foreground text-xs", PAYLOAD_PANE);

/** An outbound link to untrusted content: http(s) only, isolated from this page. */
export const SafeLink = ({ href, children, className }: { href: string | null; children: ReactNode; className?: string }) =>
  href ? (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className={cn("rounded-sm text-primary underline-offset-2 hover:underline focus-ring", className)}
    >
      {children}
    </a>
  ) : (
    <span className={className}>{children}</span>
  );

// Spelled out rather than `prose`: the app has no typography plugin, so lists
// lost their bullets and tables their lines.
const COMPACT_MARKDOWN = cn(
  "min-w-0 space-y-2 break-words text-xs leading-5 text-foreground [overflow-wrap:anywhere]",
  "[&_:is(h1,h2,h3,h4)]:mt-3 [&_:is(h1,h2,h3,h4)]:font-semibold [&_:is(h1,h2,h3,h4):first-child]:mt-0 [&_h1]:text-sm [&_h2]:text-sm",
  "[&_ul]:list-disc [&_ol]:list-decimal [&_:is(ul,ol)]:space-y-0.5 [&_:is(ul,ol)]:pl-4 [&_li]:marker:text-muted-foreground",
  "[&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
  "[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-[11px]",
  "[&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-2.5 [&_pre_code]:bg-transparent [&_pre_code]:p-0",
  "[&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_table]:border-collapse",
  "[&_:is(th,td)]:border [&_:is(th,td)]:border-border/70 [&_:is(th,td)]:px-2 [&_:is(th,td)]:py-1 [&_th]:bg-muted/60 [&_th]:text-left [&_th]:font-semibold",
  "[&_hr]:border-border",
);

/** Markdown from the web or a third-party server: no raw HTML, no images, safe links. */
export const UntrustedMarkdown = ({ content }: { content: string }) => (
  <div className={COMPACT_MARKDOWN}>
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      skipHtml
      disallowedElements={["img"]}
      unwrapDisallowed
      components={{
        a: ({ href, children }) => <SafeLink href={safeHttpUrl(href)}>{children}</SafeLink>,
      }}
    >
      {content}
    </ReactMarkdown>
  </div>
);

/** Any JSON as a readable tree: labels and values, nested lists numbered. */
export const JsonTree = ({ value, depth = 0 }: { value: unknown; depth?: number }) => {
  const { t } = useTranslation("chat");
  if (value === null || typeof value !== "object") {
    return <span className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{String(value)}</span>;
  }
  if (depth >= 3) return <span className="break-words font-mono [overflow-wrap:anywhere]">{JSON.stringify(value)}</span>;
  if (Array.isArray(value)) {
    if (!value.length) return <span className="text-muted-foreground">{t("parts.none")}</span>;
    if (value.every((item) => item === null || typeof item !== "object")) {
      return <span className="break-words">{value.map(String).join(", ")}</span>;
    }
    return (
      <ol className="list-decimal space-y-1.5 pl-4">
        {value.map((item, index) => (
          <li key={index}>
            <JsonTree value={item} depth={depth + 1} />
          </li>
        ))}
      </ol>
    );
  }
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1">
      {Object.entries(value as JsonRecord).map(([key, item]) => (
        <div key={key} className="contents">
          <dt className="text-muted-foreground">{key.replace(/_/g, " ")}</dt>
          <dd className="min-w-0">
            <JsonTree value={item} depth={depth + 1} />
          </dd>
        </div>
      ))}
    </dl>
  );
};

function RecordItem({ record, index }: { record: JsonRecord; index: number }) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const row = recordRow(record, index);
  return (
    <li className="px-3 py-2.5">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <SafeLink href={safeHttpUrl(row.href)} className="block break-words font-medium [overflow-wrap:anywhere]">
            {row.title}
          </SafeLink>
          {row.text ? <p className="line-clamp-2 break-words text-foreground/80">{row.text}</p> : null}
          {row.facts.length ? (
            <p className="flex flex-wrap gap-x-1.5 text-[11px] text-muted-foreground">
              {row.facts.map((fact, i) => (
                <span key={`${i}-${fact}`} className="flex items-center gap-1.5">
                  {i > 0 ? (
                    <span aria-hidden className="text-muted-foreground/50">
                      ·
                    </span>
                  ) : null}
                  {fact}
                </span>
              ))}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-label={t(open ? "parts.hideFields" : "parts.showFields", { title: row.title })}
          onClick={() => setOpen((value) => !value)}
          className="relative flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors after:absolute after:-inset-2.5 hover:bg-muted hover:text-foreground focus-ring"
        >
          <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      </div>
      {open ? (
        <div className="mt-2 rounded-md bg-background/70 p-2.5">
          <JsonTree value={record} />
        </div>
      ) : null}
    </li>
  );
}

const RecordListView = ({ list }: { list: RecordList }) => {
  const { t } = useTranslation("chat");
  const shown = list.items.length;
  const label =
    list.total !== null && list.total > shown
      ? t("parts.resultsShowing", { count: list.total, formatted: formatNumber(list.total), shown })
      : t("parts.results", { count: shown });
  return (
    <div className="space-y-1.5">
      {list.details ? (
        <div className="rounded-md bg-muted/50 p-3 text-xs">
          <JsonTree value={list.details} />
        </div>
      ) : null}
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <ul className={cn(PANE, "divide-y divide-border/60")}>
        {list.items.map((record, index) => (
          <RecordItem key={index} record={record} index={index} />
        ))}
      </ul>
    </div>
  );
};

/**
 * A parsed JSON result: rows for a list of records, a tree for anything else.
 * `cut` says the text was cut for display (by the bridge, or repaired here).
 */
export function JsonResultView({ value, cut }: { value: unknown; cut?: boolean }) {
  const { t } = useTranslation("chat");
  const list = findRecordList(value, cut);
  return (
    <div className="space-y-1.5">
      {list ? (
        <RecordListView list={list} />
      ) : (
        <div className={cn(PANE, "p-3")}>
          <JsonTree value={value} />
        </div>
      )}
      {cut ? (
        <p className="text-xs italic text-muted-foreground">
          {list ? t("parts.resultCutAfter", { count: list.items.length }) : t("parts.resultCut")}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The result of a tool with no view of its own (any MCP server's, mostly): JSON
 * as rows or a tree, text as a Markdown preview. A result the generic view
 * already draws well — image blocks, or one saved to a file because it was too
 * large — goes to `fallback`.
 */
export function UnknownToolResult({ tool, fallback }: { tool: TimelineToolExecution; fallback: ReactNode }) {
  const { t } = useTranslation("chat");
  const result = tool.result;
  if (!result || parseToolResultImages(result).length || parseEvictedToolResult(result)) return <>{fallback}</>;
  const json = parseJsonResult(result);
  if (json) return <JsonResultView value={json.value} cut={json.repaired || tool.resultTruncated} />;
  return (
    <div className="space-y-1.5">
      <div className={cn(PANE, "p-3")}>
        <UntrustedMarkdown content={result} />
      </div>
      {tool.resultTruncated ? (
        <p className="text-xs italic text-muted-foreground">{t("parts.resultCut")}</p>
      ) : null}
    </div>
  );
}
