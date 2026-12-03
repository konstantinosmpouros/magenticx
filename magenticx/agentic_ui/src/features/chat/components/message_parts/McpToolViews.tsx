/**
 * Results of MCP tool steps (Tavily, and any server a user adds), each in the
 * form its content takes: web results as cards, an extracted page as
 * Markdown, a crawl as a list of pages.
 *
 * MCP output is **untrusted** — it is text from the open web or a third-party
 * server. So it is never rendered as HTML (`skipHtml`), never loads images
 * (`img` is disallowed: no tracking pixels, no IP leak to whoever hosts them),
 * and links are http(s)-only, open in a new tab and carry `noopener noreferrer
 * nofollow`. Parsing lives in `lib/mcpToolPresentation.ts`; anything it does not
 * recognise goes to `JsonResultView` (rows for a list, a tree otherwise), never
 * a JSON blob.
 *
 * MCP steps show no arguments pane: the title and meta already carry what
 * matters (query, URL). A failed call still shows them, through the
 * generic view, so debugging never loses information.
 */
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ReactNode } from "react";

import { PAYLOAD_PANE, ToolOutput } from "@/shared/ui/ai-elements/tool";
import { plainSnippet } from "@/shared/lib/citations";
import { cn } from "@/shared/lib/utils";
import type { TimelineToolExecution } from "@/shared/lib/types";
import { parseJsonResult } from "@/features/chat/lib/jsonResult";
import {
  parseTavilyPages,
  parseTavilyResults,
  safeHttpUrl,
  shortUrl,
} from "@/features/chat/lib/mcpToolPresentation";

import { JsonResultView, SafeLink } from "./JsonResultView";

const PANE = cn("min-w-0 rounded-md bg-muted/50 text-foreground text-xs", PAYLOAD_PANE);
const COMPACT_MARKDOWN =
  "prose prose-sm max-w-none dark:prose-invert text-xs [&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-xs [&_h4]:text-xs [&_:is(h1,h2,h3,h4)]:font-semibold [&_:is(h1,h2,h3,h4)]:mb-1 [&_:is(h1,h2,h3,h4)]:mt-2";

const Note = ({ children }: { children: ReactNode }) => (
  <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground italic">{children}</p>
);

const TruncatedNote = ({ show }: { show?: boolean }) =>
  show ? <Note>Result truncated for display — the agent saw the full output.</Note> : null;

/** Markdown from the web: no raw HTML, no images, safe links. */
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

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export const McpResultView = ({ tool }: { tool: TimelineToolExecution }) => {
  const result = tool.result;
  if (result === undefined) return null;
  const generic = <ToolOutput output={result} truncated={tool.resultTruncated} />;

  switch (tool.name) {
    case "tavily-search": {
      const results = parseTavilyResults(result);
      if (!results) break;
      if (!results.length) return <Note>No results.</Note>;
      return (
        <div className="space-y-1.5">
          <ul className={cn(PANE, "space-y-2.5 p-3")}>
            {results.map((item, index) => {
              const href = safeHttpUrl(item.url);
              return (
                <li key={`${item.url}-${index}`} className="min-w-0">
                  <SafeLink href={href} className="font-medium">
                    {item.title || item.url || "Untitled"}
                  </SafeLink>
                  {item.url ? <p className="truncate text-muted-foreground">{shortUrl(item.url)}</p> : null}
                  {item.content ? <p className="line-clamp-3 break-words">{plainSnippet(item.content)}</p> : null}
                </li>
              );
            })}
          </ul>
          <TruncatedNote show={tool.resultTruncated} />
        </div>
      );
    }

    case "tavily-extract": {
      const pages = parseTavilyResults(result);
      if (!pages) break;
      if (!pages.length) return <Note>Nothing could be extracted.</Note>;
      return (
        <div className="space-y-2">
          {pages.map((page, index) => (
            <div key={`${page.url}-${index}`} className="space-y-1">
              <SafeLink href={safeHttpUrl(page.url)} className="font-medium text-xs">
                {page.title || page.url || "Untitled"}
              </SafeLink>
              {page.content ? (
                <div className={cn(PANE, "p-3")}>
                  <UntrustedMarkdown content={page.content} />
                </div>
              ) : (
                <Note>No content.</Note>
              )}
            </div>
          ))}
          <TruncatedNote show={tool.resultTruncated} />
        </div>
      );
    }

    case "tavily-crawl":
    case "tavily-map": {
      const crawl = parseTavilyPages(result);
      if (!crawl) break;
      if (!crawl.pages.length) return <Note>No pages found.</Note>;
      return (
        <div className="space-y-1.5">
          <ul className={cn(PANE, "space-y-1 p-2")}>
            {crawl.pages.map((page, index) => (
              <li key={`${page.url}-${index}`} className="min-w-0">
                {page.content ? (
                  <details>
                    <summary className="cursor-pointer truncate">
                      <SafeLink href={safeHttpUrl(page.url)}>{shortUrl(page.url)}</SafeLink>
                    </summary>
                    <p className="mt-1 line-clamp-6 whitespace-pre-wrap break-words pl-4 text-muted-foreground">
                      {page.content}
                    </p>
                  </details>
                ) : (
                  <SafeLink href={safeHttpUrl(page.url)} className="block truncate">
                    {shortUrl(page.url)}
                  </SafeLink>
                )}
              </li>
            ))}
          </ul>
          <TruncatedNote show={tool.resultTruncated} />
        </div>
      );
    }

    default: {
      // Any other MCP tool: JSON as rows or a readable tree (repaired when the
      // bridge cut it), text as-is.
      const json = parseJsonResult(result);
      if (json) return <JsonResultView value={json.value} cut={json.repaired || tool.resultTruncated} />;
      return generic;
    }
  }
  return generic;
};
