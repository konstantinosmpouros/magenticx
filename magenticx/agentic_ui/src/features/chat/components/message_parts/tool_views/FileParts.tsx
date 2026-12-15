/**
 * The pieces a file tool's step is drawn with: a file as a chip (type icon,
 * name, its folder dimmed), a file pane (a header strip over the content),
 * content shown as what it is (Markdown rendered, CSV as a table, code
 * highlighted), a preview clipped with a fade that expands to its full height,
 * and a result saved to a file because it was too large.
 *
 * Written for this app: no shadcn / AI Elements part draws a file inline in a
 * chain-of-thought step. They reuse the file-kind icons the attachment and
 * artifact cards use, the app's MarkdownRenderer and CodeBlock, and the
 * semantic tokens only.
 */
import { Trans, useTranslation } from "react-i18next";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ChevronDown, Folder } from "lucide-react";
import type { BundledLanguage } from "shiki";

import { CodeBlock } from "@/shared/ui/ai-elements/code-block";
import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import { EASE_ENTER, REVEAL_TIMING } from "@/shared/lib/motion/panels";
import { fileIcon, fileIconTone, fileTypeOf } from "@/shared/lib/fileKind";
import { cn } from "@/shared/lib/utils";
import { basename, languageForPath } from "@/features/chat/lib/toolPresentation";

export const Quiet = ({ children }: { children: ReactNode }) => (
  <p className="text-xs italic text-muted-foreground">{children}</p>
);

/** A file as a chip: its type icon, its name, its folder dimmed; the full path on hover. */
export function FileChip({
  path,
  label,
  dir,
  count,
  folder,
}: {
  path: string;
  label: string;
  dir?: string;
  count?: number;
  folder?: boolean;
}) {
  const type = fileTypeOf("", label);
  const Icon = folder ? Folder : fileIcon(type, label);
  return (
    <span
      title={path}
      className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-border/60 bg-muted/30 px-2 text-xs text-foreground"
    >
      <Icon aria-hidden size={14} className={cn("shrink-0", folder ? "text-muted-foreground" : fileIconTone(type, label))} />
      <span className="truncate">{label}</span>
      {dir ? <span className="min-w-0 truncate text-muted-foreground">{dir}</span> : null}
      {count !== undefined ? (
        <span className="ml-0.5 shrink-0 rounded bg-muted px-1 text-[10px] font-medium tabular-nums text-muted-foreground">
          {count}
        </span>
      ) : null}
    </span>
  );
}

/** A file pane: a header strip (icon, name or a live label, kind) over its content. */
export function FilePane({
  path,
  kind,
  live,
  children,
}: {
  path: string;
  kind?: string;
  /** Shown instead of the name while the file is still being written. */
  live?: string;
  children: ReactNode;
}) {
  const name = basename(path) || "file";
  const type = fileTypeOf("", name);
  const Icon = fileIcon(type, name);
  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-border/60 bg-muted/20 text-foreground">
      <div className="flex items-center gap-2 border-b border-border/50 px-3 py-1.5 text-xs">
        <Icon aria-hidden size={14} className={cn("shrink-0", fileIconTone(type, name))} />
        <span className="truncate font-medium" title={path}>
          {live ?? name}
        </span>
        {kind ? <span className="ml-auto shrink-0 text-muted-foreground">{kind}</span> : null}
      </div>
      {children}
    </div>
  );
}

/**
 * Content clipped to a preview height with a fade at the bottom, expanding to
 * its full height (animated, measured) behind "Show all".
 */
export function Expandable({ children, collapsed = 168, unit }: { children: ReactNode; collapsed?: number; unit?: string }) {
  const { t } = useTranslation("chat");
  const ref = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(0);
  const [open, setOpen] = useState(false);
  const reduce = useReducedMotion();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setFull(el.scrollHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // A preview that is barely taller than the cut is shown whole.
  const clips = full > collapsed + 32;
  return (
    <div>
      <motion.div
        initial={false}
        animate={{ height: !clips ? "auto" : open ? full : collapsed }}
        transition={{ duration: reduce ? 0 : REVEAL_TIMING.open, ease: EASE_ENTER }}
        className={cn("overflow-hidden", clips && !open && "[mask-image:linear-gradient(to_bottom,black_55%,transparent)]")}
      >
        <div ref={ref}>{children}</div>
      </motion.div>
      {clips ? (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex w-full items-center justify-center gap-1 border-t border-border/50 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-ring"
        >
          {open ? t("toolViews.showLess") : unit ? t("toolViews.showAllUnit", { unit }) : t("toolViews.showAll")}
          <ChevronDown aria-hidden className={cn("size-3 transition-transform duration-200", open && "rotate-180")} />
        </button>
      ) : null}
    </div>
  );
}

/** A small table for CSV / TSV text (the first rows; the rest counted). */
function CsvTable({ text }: { text: string }) {
  const { t } = useTranslation("chat");
  const separator = text.includes("\t") ? "\t" : ",";
  const [head = [], ...body] = text
    .replace(/\n$/, "")
    .split("\n")
    .map((line) => line.split(separator));
  const shown = body.slice(0, 12);
  return (
    <div className="overflow-x-auto px-3 py-2">
      <table className="w-full text-xs tabular-nums">
        <thead>
          <tr className="border-b border-border/60 text-left text-muted-foreground">
            {head.map((cell, index) => (
              <th key={index} className="px-2 py-1 font-medium">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-b border-border/30 last:border-0">
              {row.map((cell, index) => (
                <td key={index} className="px-2 py-1">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {body.length > shown.length ? <Quiet>{t("toolViews.moreRows", { count: body.length - shown.length })}</Quiet> : null}
    </div>
  );
}

/** A file's content as what it is: Markdown rendered, CSV as a table, code highlighted. */
export function FileContent({ path, content }: { path: string; content: string }) {
  const language = languageForPath(path) as string;
  if (language === "markdown") {
    return (
      <div className="px-4 py-3">
        <MarkdownRenderer content={content} className="text-sm [&_:is(h1,h2,h3)]:mt-1 [&_h1]:text-base [&_h2]:text-sm" />
      </div>
    );
  }
  if (language === "csv") return <CsvTable text={content} />;
  return (
    <CodeBlock
      className="[&_pre]:whitespace-pre-wrap [&_pre]:break-words [&_pre]:!bg-transparent"
      code={content}
      language={language as BundledLanguage}
    />
  );
}

/**
 * A result too large for the agent's context, which deepagents saved to a
 * file: where it went and the head and tail it kept — never the model's
 * instructions about reading it in parts.
 */
export function EvictedView({ path, preview }: { path: string; preview: string }) {
  const { t } = useTranslation("chat");
  const lines = preview.split("\n").filter((line) => !/^\[Command (succeeded|failed) with exit code -?\d+\]$/.test(line.trim()));
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">
        <Trans
          t={t}
          i18nKey="toolViews.evictedLead"
          values={{ path }}
          components={{ path: <span className="font-medium text-foreground" /> }}
        />
      </p>
      <pre className="whitespace-pre-wrap break-words rounded-md bg-muted/30 px-3 py-2 font-mono text-[11.5px] leading-5">
        {lines.map((line, index) => {
          const gap = /^\.\.\. \[(\d+) lines truncated\] \.\.\.$/.exec(line.trim());
          return (
            <span key={index} className={cn("block", gap && "italic text-muted-foreground")}>
              {gap ? t("toolViews.linesNotShown", { count: Number(gap[1]) }) : line}
            </span>
          );
        })}
      </pre>
    </div>
  );
}
