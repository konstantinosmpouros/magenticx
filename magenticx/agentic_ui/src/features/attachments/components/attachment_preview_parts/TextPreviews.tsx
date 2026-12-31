import * as React from "react";
import Papa from "papaparse";
import { useTranslation } from "react-i18next";

import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import { cn } from "@/shared/lib/utils";
import { getCachedTokens, tokenizeCode, type TokenizedCode } from "@/shared/lib/highlighter";

/*
 * The text previews draw straight onto the preview's surface: no inner card,
 * no label row. Copy lives in the preview header.
 */

type TextPreviewProps = {
  content: string;
  language?: string;
  /** A gutter of line numbers (the skill page's file viewer). */
  lineNumbers?: boolean;
  /** Replaces the default padding and type size. */
  className?: string;
};

/**
 * Above this size a code file is shown as plain text: tokenizing (and rendering
 * a span per token for) a multi-megabyte file would stall the main thread.
 */
const HIGHLIGHT_LIMIT_CHARS = 200_000;

/**
 * The preview's highlight, from the app's one shared shiki instance (plan 45:
 * highlight.js is gone). Plain text shows at once; the tokens replace it when
 * the grammar has loaded, or straight away when the same text was seen before.
 */
function usePreviewTokens(content: string, language: string | undefined): TokenizedCode | null {
  const lang = language || "text";
  const highlightable = content.length <= HIGHLIGHT_LIMIT_CHARS;
  const cached = React.useMemo(
    () => (highlightable ? getCachedTokens(content, lang) : null),
    [content, lang, highlightable],
  );
  const [loaded, setLoaded] = React.useState<{
    content: string;
    lang: string;
    tokens: TokenizedCode;
  } | null>(null);

  React.useEffect(() => {
    if (!highlightable || cached) return;
    let cancelled = false;
    tokenizeCode(content, lang)
      .then((tokens) => {
        if (!cancelled) setLoaded({ content, lang, tokens });
      })
      .catch(() => {
        // Highlighting is decoration: on failure the plain text stays.
      });
    return () => {
      cancelled = true;
    };
  }, [content, lang, highlightable, cached]);

  if (cached) return cached;
  // A result for an earlier file or language is never shown for this one.
  return loaded && loaded.content === content && loaded.lang === lang ? loaded.tokens : null;
}

export function CodeTextPreview({ content, language, lineNumbers = false, className }: TextPreviewProps) {
  const tokenized = usePreviewTokens(content, language);
  const plainLines = React.useMemo(
    () => (lineNumbers && !tokenized ? content.split("\n") : null),
    [content, lineNumbers, tokenized],
  );

  const renderToken = (token: TokenizedCode["tokens"][number][number], tokenIndex: number) => (
    <span
      key={tokenIndex}
      // Light theme colour inline; the dark theme reads shiki's
      // `--shiki-dark` value (as the approval panel does).
      className="dark:!text-[var(--shiki-dark)]"
      style={{ color: token.color, ...(token.htmlStyle as React.CSSProperties | undefined) }}
    >
      {token.content}
    </span>
  );

  if (lineNumbers) {
    const rows = tokenized ? tokenized.tokens.length : (plainLines?.length ?? 0);
    return (
      <pre
        className={cn(
          "h-full overflow-auto py-3 font-mono text-[12.5px] leading-[1.65] text-foreground",
          className,
        )}
      >
        <code className="grid min-w-max grid-cols-[auto_1fr]">
          {Array.from({ length: rows }, (_, lineIndex) => (
            // Lines never reorder; the index is their identity.
            <span key={lineIndex} className="contents">
              <span
                aria-hidden
                className="select-none pl-3.5 pr-3 text-right text-[11px] tabular-nums text-muted-foreground/50"
              >
                {lineIndex + 1}
              </span>
              <span className="whitespace-pre pr-4">
                {tokenized
                  ? tokenized.tokens[lineIndex].map(renderToken)
                  : plainLines?.[lineIndex] || " "}
              </span>
            </span>
          ))}
        </code>
      </pre>
    );
  }

  return (
    <pre
      className={cn(
        "h-full overflow-auto px-5 py-5 font-mono text-[13px] leading-6 text-foreground sm:px-8 sm:py-6",
        className,
      )}
    >
      {tokenized ? (
        <code>
          {tokenized.tokens.map((line, lineIndex) => (
            // Lines and tokens never reorder; the index is their identity.
            <React.Fragment key={lineIndex}>
              {lineIndex > 0 ? "\n" : null}
              {line.map(renderToken)}
            </React.Fragment>
          ))}
        </code>
      ) : (
        <code>{content}</code>
      )}
    </pre>
  );
}

/** A markdown file as a document: one readable column, centred on the surface. */
export function MarkdownPreview({ content }: { content: string }) {
  return (
    <div className="h-full overflow-auto">
      <article className="mx-auto max-w-[46rem] px-6 py-8 text-[15.5px] leading-relaxed text-foreground sm:px-10 sm:py-10">
        <MarkdownRenderer content={content} diagrams />
      </article>
    </div>
  );
}

export function JsonPreview({ content }: { content: string }) {
  const parsed = React.useMemo(() => {
    try {
      return JSON.stringify(JSON.parse(content), null, 2);
    } catch {
      return null;
    }
  }, [content]);

  return <CodeTextPreview content={parsed ?? content} language="json" />;
}

/** The rows a CSV preview shows. */
const CSV_PREVIEW_ROWS = 500;

export function CsvPreview({ content }: { content: string }) {
  const { t } = useTranslation("attachments");
  const rows = React.useMemo(() => {
    // `preview` stops the parser after the rows shown: a large CSV was parsed
    // whole on the main thread only to keep its first 500 rows (plan 45).
    const parsed = Papa.parse<string[]>(content.trim(), {
      skipEmptyLines: true,
      preview: CSV_PREVIEW_ROWS,
    });
    return (parsed.data || []).slice(0, CSV_PREVIEW_ROWS);
  }, [content]);

  const maxColumns = Math.min(
    80,
    rows.reduce((max, row) => Math.max(max, row.length), 0),
  );
  const [header, ...body] = rows;

  return (
    <div className="h-full overflow-auto">
      <table className="min-w-full border-separate border-spacing-0 text-left text-[13px] text-foreground">
        {header ? (
          <thead>
            <tr>
              {Array.from({ length: maxColumns }).map((_, columnIndex) => (
                <th
                  key={`csv-head-${columnIndex}`}
                  scope="col"
                  className="sticky top-0 z-10 max-w-[22rem] whitespace-pre-wrap border-b border-r border-border/50 bg-muted/60 px-3 py-2 align-top font-semibold backdrop-blur last:border-r-0"
                >
                  {header[columnIndex] ?? ""}
                </th>
              ))}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={`csv-row-${rowIndex}`} className="hover:bg-[hsl(var(--hover-surface))]">
              {Array.from({ length: maxColumns }).map((_, columnIndex) => (
                <td
                  key={`csv-cell-${rowIndex}-${columnIndex}`}
                  className="max-w-[22rem] whitespace-pre-wrap border-b border-r border-border/40 px-3 py-2 align-top tabular-nums last:border-r-0"
                >
                  {row[columnIndex] ?? ""}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length >= CSV_PREVIEW_ROWS ? (
        <p className="px-4 py-3 text-xs text-muted-foreground">
          {t("preview.csvCapped", { count: CSV_PREVIEW_ROWS })}
        </p>
      ) : null}
    </div>
  );
}
