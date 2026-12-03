/**
 * A JSON tool result the UI has no dedicated view for (any MCP server's tool):
 * a list of records as one row each — its name as a link, a line about it, a
 * few facts, and every field one click away — and anything else as a readable
 * label / value tree. Never a JSON blob, also when the bridge cut the result
 * mid-way (`parseJsonResult` repairs it; the note says it was cut).
 *
 * Written here rather than from a shadcn / AI Elements part: none renders an
 * arbitrary record list. Rows are a plain list with a disclosure button.
 *
 * The content is untrusted: no HTML, no images, and links are http(s) only,
 * opened in a new tab with `noopener noreferrer nofollow`.
 */
import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

import { PAYLOAD_PANE } from "@/shared/ui/ai-elements/tool";
import { cn } from "@/shared/lib/utils";
import { findRecordList, recordRow, type JsonRecord, type RecordList } from "@/features/chat/lib/jsonResult";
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

/** Any JSON as a readable tree: labels and values, nested lists numbered. */
export const JsonTree = ({ value, depth = 0 }: { value: unknown; depth?: number }) => {
  if (value === null || typeof value !== "object") {
    return <span className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{String(value)}</span>;
  }
  if (depth >= 3) return <span className="break-words font-mono [overflow-wrap:anywhere]">{JSON.stringify(value)}</span>;
  if (Array.isArray(value)) {
    if (!value.length) return <span className="text-muted-foreground">none</span>;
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
          aria-label={`${open ? "Hide" : "Show"} all fields of ${row.title}`}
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
  const shown = list.items.length;
  const label =
    list.total !== null && list.total > shown
      ? `${list.total.toLocaleString()} results · showing ${shown}`
      : `${shown} ${shown === 1 ? "result" : "results"}`;
  return (
    <div className="space-y-1.5">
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
          Result cut for display{list ? ` after ${list.items.length} items` : ""} — the agent saw the full output.
        </p>
      ) : null}
    </div>
  );
}
