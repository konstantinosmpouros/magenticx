/**
 * The panel an approval opens: the card's own lower part (full width, a
 * recessed well, never a box inside a box) holding the one detail worth reading
 * before deciding.
 *
 * Written here rather than built on `ai-elements/code-block`: that block is a
 * bordered box that scrolls sideways, and here every line must wrap in place
 * (a long line continues under its own text, beside its line number) inside a
 * flush panel. The highlighting is the same shared highlighter
 * (`shared/lib/highlighter.ts`) and the same `--shiki-dark` colours.
 */
import { useTranslation } from "react-i18next";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { ThemedToken } from "shiki";

import {
  approvalSentence,
  fieldName,
  hasApprovalPanel,
  isLongApprovalDetail,
  looksLikeMarkdown,
  type ApprovalAction,
  type ApprovalDetail,
} from "@/features/chat/lib/approvalActions";
import { getCachedTokens, tokenizeCode, type TokenizedCode } from "@/shared/lib/highlighter";
import { cn } from "@/shared/lib/utils";
import { ScrollClip } from "@/features/chat/components/ScrollClip";
import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import { SiteIcon } from "@/shared/ui/site-icon";

// How much of a long detail shows before "Show all": enough lines to tell
// what it is. Opened, it scrolls inside, so Deny and Allow stay on the screen.
const CLIP_PX = 184;
const WRAP = "min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]";

/** `label`: the button's words; left out, the detail is shown whole while the card has room for it. */
function Clipped({ long = false, label, name, children }: { long?: boolean; label?: string; name: string; children: ReactNode }) {
  const { t } = useTranslation("chat");
  return (
    <ScrollClip
      label={name}
      collapsed={long ? CLIP_PX : undefined}
      long={long}
      toggle={({ open, onToggle }) => (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="focus-ring flex h-8 w-full items-center justify-center gap-1 border-t border-border/50 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
        >
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")} aria-hidden />
          {open ? t("approval.showLess") : label}
        </button>
      )}
    >
      {children}
    </ScrollClip>
  );
}

/** Highlighted code with a line-number gutter; a long line wraps under its own text. */
function CodeLines({ code, language }: { code: string; language: string }) {
  const [tokens, setTokens] = useState<TokenizedCode | null>(() => getCachedTokens(code, language));
  useEffect(() => {
    let live = true;
    tokenizeCode(code, language)
      .then((result) => {
        if (live) setTokens(result);
      })
      // Highlighting is decoration: on failure the plain text stays.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [code, language]);
  const lines: ThemedToken[][] =
    tokens?.tokens ?? code.split("\n").map((line) => (line ? [{ content: line, offset: 0 } as ThemedToken] : []));
  return (
    <div className="py-2.5 font-mono text-[12px] leading-[1.65]">
      {lines.map((line, i) => (
        <div key={i} className="grid grid-cols-[2.6rem_1fr] pr-4">
          <span aria-hidden className="select-none pr-3 text-right tabular-nums text-muted-foreground/45">
            {i + 1}
          </span>
          <span className={WRAP}>
            {line.length
              ? line.map((token, j) => (
                  <span
                    key={j}
                    className="dark:!text-[var(--shiki-dark)]"
                    style={{ color: token.color, ...(token.htmlStyle as CSSProperties | undefined) }}
                  >
                    {token.content}
                  </span>
                ))
              : " "}
          </span>
        </div>
      ))}
    </div>
  );
}

function DiffLines({ before, after }: { before: string; after: string }) {
  const { t } = useTranslation("chat");
  const rows = [
    ...(before ? before.split("\n").map((text) => ({ text, added: false })) : []),
    ...(after ? after.split("\n").map((text) => ({ text, added: true })) : []),
  ];
  return (
    <div className="py-2 font-mono text-[12px] leading-[1.65]">
      {rows.map((row, i) => (
        <div
          key={i}
          className={cn(
            "grid grid-cols-[2.6rem_1fr] pr-4",
            row.added ? "bg-success/10 text-foreground" : "bg-destructive/[0.07] text-foreground/70",
          )}
        >
          <span aria-hidden className={cn("select-none pr-3 text-right", row.added ? "text-success" : "text-destructive")}>
            {row.added ? "+" : "−"}
          </span>
          <span className={WRAP}>
            <span className="sr-only">{row.added ? t("approval.added") : t("approval.removed")}</span>
            {row.text || " "}
          </span>
        </div>
      ))}
    </div>
  );
}

/** A command, read whole before it runs: never behind a button; a wrapped line hangs under the text. */
function TerminalLines({ command }: { command: string }) {
  return (
    <div className="bg-terminal px-4 py-3 font-mono text-[12.5px] leading-[1.65] text-terminal-foreground">
      {command.split("\n").map((line, i) => (
        <div key={i} className="grid grid-cols-[1.15rem_1fr]">
          <span aria-hidden className="select-none text-terminal-prompt">
            {i === 0 ? "$" : ""}
          </span>
          <span className={WRAP}>{line}</span>
        </div>
      ))}
    </div>
  );
}

/** `name`: what is asked, the name of the area that scrolls. */
function DetailBody({ detail, name }: { detail: ApprovalDetail; name: string }) {
  const { t } = useTranslation("chat");
  const long = isLongApprovalDetail(detail);
  switch (detail.kind) {
    case "code": {
      const lines = detail.code.split("\n").length;
      return (
        <Clipped long={long} name={name} label={t("approval.showAllLines", { count: lines })}>
          <CodeLines code={detail.code} language={detail.language} />
        </Clipped>
      );
    }
    case "diff":
      return (
        <Clipped name={name}>
          <DiffLines before={detail.before} after={detail.after} />
        </Clipped>
      );
    case "terminal":
      return (
        <Clipped name={name}>
          <TerminalLines command={detail.command} />
        </Clipped>
      );
    case "markdown":
      return (
        <Clipped long={long} name={name} label={t("approval.readAll")}>
          <div className="px-4 py-3 text-[13px] leading-relaxed [&_p]:my-1">
            <MarkdownRenderer content={detail.text} />
          </div>
        </Clipped>
      );
    case "urls":
      return (
        <Clipped name={name}>
          <ul className="divide-y divide-border/50">
            {detail.urls.map((url) => {
              let host = url;
              let path = "";
              try {
                const parsed = new URL(url);
                host = parsed.hostname.replace(/^www\./, "");
                path = parsed.pathname === "/" ? "" : parsed.pathname;
              } catch {
                /* shown as written */
              }
              return (
                <li key={url} className="flex min-w-0 items-center gap-2.5 px-4 py-2 text-[12.5px]">
                  <SiteIcon site={url} size={16} />
                  <span className="shrink-0 font-medium text-foreground">{host}</span>
                  <span className="min-w-0 truncate text-muted-foreground">{path}</span>
                </li>
              );
            })}
          </ul>
        </Clipped>
      );
    case "fields":
      return (
        <Clipped long={long} name={name} label={t("approval.showAll")}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 px-4 py-3 text-[12.5px]">
            {detail.fields.map((field, index) => (
              <div key={fieldName(field)} className="contents">
                {/* The name of an object is said once, above its values. */}
                {field.group && field.group !== detail.fields[index - 1]?.group ? (
                  <dt className="col-span-2 pt-1 text-foreground/80">{field.group}</dt>
                ) : null}
                <dt className={cn("text-muted-foreground", field.group && "pl-3")}>{field.label}</dt>
                <dd className={cn(WRAP, "text-foreground", field.mono && "font-mono text-[12px]")}>
                  {/* A body the model wrote in Markdown reads rendered, not with its `**` markers. */}
                  {!field.mono && !detail.whole && looksLikeMarkdown(field.value) ? (
                    <MarkdownRenderer content={field.value} className="whitespace-normal text-[12.5px] leading-relaxed [&_:is(h1,h2,h3,h4)]:m-0 [&_:is(h1,h2,h3,h4)]:text-[13px] [&_p]:m-0" />
                  ) : (
                    field.value
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </Clipped>
      );
  }
}

/** The opened panel: the agent's note for this gate (if it wrote one), then the detail. */
export function ApprovalDetailPanel({ action }: { action: ApprovalAction }) {
  if (!hasApprovalPanel(action)) return null;
  return (
    <div className="border-t border-border/60 bg-muted/35 dark:bg-muted/60">
      {action.note ? (
        <p className={cn("px-4 text-[13px] text-muted-foreground", action.detail ? "pt-3" : "py-3")}>{action.note}</p>
      ) : null}
      {action.detail ? <DetailBody detail={action.detail} name={approvalSentence(action)} /> : null}
    </div>
  );
}
