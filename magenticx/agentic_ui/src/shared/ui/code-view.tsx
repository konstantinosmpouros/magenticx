/**
 * A read-only code block in the theme's colours, with line numbers: the agent
 * builder's `agent.yaml` and the Plugins page's `mcp.json`.
 *
 * Written here rather than taken from `ai-elements/code-block` (shiki): that
 * one loads a highlighter and a theme of its own, and these views only need
 * the theme's semantic colours over a tiny line tokenizer per language, in
 * light and dark alike. Promoted from the builder's `YamlCode` once the
 * Plugins page became its second user.
 */
import { CODE_TOKEN_CLASS } from "@/shared/lib/consts";
import type { CodeToken } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";

export function CodeView({
  lines,
  label,
  className,
}: {
  /** The text as tokenized lines (one array of tokens per line). */
  lines: CodeToken[][];
  /** The block's accessible name, e.g. the file it shows. */
  label: string;
  className?: string;
}) {
  return (
    <pre
      aria-label={label}
      tabIndex={0}
      className={cn(
        "scrollbar-muted overflow-auto rounded-2xl border border-border/60 bg-muted/25 py-3 font-mono text-xs leading-[1.6] focus-ring",
        className,
      )}
    >
      <code className="grid min-w-max grid-cols-[auto_1fr]">
        {lines.map((tokens, index) => (
          <span key={index} className="contents">
            <span
              className="select-none pl-3.5 pr-3 text-right text-[11px] tabular-nums text-muted-foreground/50"
              aria-hidden
            >
              {index + 1}
            </span>
            <span className="whitespace-pre pr-4">
              {tokens.length
                ? tokens.map((token, i) => (
                    <span key={i} className={CODE_TOKEN_CLASS[token.kind]}>
                      {token.text}
                    </span>
                  ))
                : " "}
            </span>
          </span>
        ))}
      </code>
    </pre>
  );
}
