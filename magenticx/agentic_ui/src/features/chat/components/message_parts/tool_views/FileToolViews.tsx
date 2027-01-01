/**
 * The filesystem tools' step bodies: what `ls` / `glob` listed (file chips,
 * folders first), what `grep` found (chips with counts; a chip opens its
 * matching lines), a file `write_file` wrote (rendered by type, live while its
 * arguments stream) and an `edit_file` diff. Written for this app, from the
 * pieces in `FileParts`; see that file for why none is a shadcn part.
 */
import { i18n } from "@/shared/lib/i18n";
import { useTranslation } from "react-i18next";
import { useRef, useState } from "react";

import { Reveal } from "@/shared/ui/reveal";
import { parseEvictedToolResult } from "@/shared/lib/evictedToolResult";
import { cn, escapeRegExp } from "@/shared/lib/utils";
import type { TimelineToolExecution } from "@/shared/lib/types";
import {
  basename,
  languageForPath,
  parseGrep,
  parsePathList,
  type ToolArgs,
} from "@/features/chat/lib/toolPresentation";
import { relativePath, splitRelative } from "@/features/chat/lib/toolOutcome";
import { countLines, newestLines } from "@/features/chat/lib/liveText";
import { partialToolArgs } from "@/shared/lib/partialToolArgs";
import { ScrollClip } from "@/features/chat/components/ScrollClip";
import { EvictedView, Expandable, FileChip, FileContent, FilePane, Quiet } from "./FileParts";

const text = (args: ToolArgs, key: string): string => (typeof args[key] === "string" ? (args[key] as string) : "");

const lines = (count: number): string => i18n.t("chat:toolViews.lines", { count });

/** Lines of a file or an edit still being written that the live pane shows: its newest ones. */
const LIVE_TAIL_LINES = 10;

const KIND_NAMES: Record<string, string> = {
  markdown: "Markdown",
  python: "Python",
  typescript: "TypeScript",
  tsx: "TSX",
  javascript: "JavaScript",
  json: "JSON",
  yaml: "YAML",
  csv: "CSV",
  bash: "Shell",
  sql: "SQL",
  html: "HTML",
  css: "CSS",
  toml: "TOML",
  text: "Text",
};

/** A path as a chip relative to the folder the call looked in. */
const chipFor = (path: string, base: string, count?: number) => {
  const { name, dir } = splitRelative(relativePath(path, base));
  return <FileChip key={path} path={path} label={name} dir={dir} count={count} />;
};

/** `ls` / `glob`: the entries as chips, folders first; a quiet note when there are none. */
export function ListView({ tool, args }: { tool: TimelineToolExecution; args: ToolArgs }) {
  const { t } = useTranslation("chat");
  const list = parsePathList(tool.result);
  if (!list) return tool.result ? <Quiet>{tool.result}</Quiet> : null;
  if (!list.paths.length) return <Quiet>{tool.name === "ls" ? t("toolViews.emptyFolder") : t("toolViews.noFilesMatch")}</Quiet>;
  const base = text(args, "path") || "/";
  const entries = list.paths
    .map((path) => ({ path, folder: path.endsWith("/"), rel: relativePath(path.replace(/\/$/, ""), base) }))
    .sort((a, b) => Number(b.folder) - Number(a.folder) || a.rel.localeCompare(b.rel));
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-1.5">
        {entries.map((entry) => {
          const { name, dir } = splitRelative(entry.rel);
          return (
            <FileChip
              key={entry.path}
              path={entry.path}
              label={entry.folder ? `${name}/` : name}
              dir={dir}
              folder={entry.folder}
            />
          );
        })}
      </div>
      {list.note ? <Quiet>{list.note}</Quiet> : null}
    </div>
  );
}

/** The pattern inside a matched line, highlighted (a literal when it is not a valid regex). */
function Hit({ line, pattern }: { line: string; pattern: string }) {
  let matcher: RegExp;
  try {
    matcher = new RegExp(`(${pattern})`, "g");
  } catch {
    matcher = new RegExp(`(${escapeRegExp(pattern)})`, "g");
  }
  return (
    <>
      {line.split(matcher).map((part, index) =>
        index % 2 === 1 ? (
          <mark key={index} className="rounded-sm bg-primary/20 px-0.5 text-foreground">
            {part}
          </mark>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

type GrepFile = { path: string; lines: { line: string; text: string }[] };

/**
 * grep's content mode: the matched files as chips with their counts, like the
 * other modes; a chip opens that file's matching lines below (one file at a
 * time, height-animated) and a second click folds them.
 */
function GrepContent({ files, base, pattern }: { files: GrepFile[]; base: string; pattern: string }) {
  const { t } = useTranslation("chat");
  const [openPath, setOpenPath] = useState<string | null>(null);
  const open = files.find((file) => file.path === openPath) ?? null;
  // Keeps the folding file's lines in place while they animate closed.
  const last = useRef(open);
  if (open) last.current = open;
  const shown = last.current;
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-1.5">
        {files.map((file) => {
          const { name, dir } = splitRelative(relativePath(file.path, base));
          const active = file.path === openPath;
          return (
            <button
              key={file.path}
              type="button"
              aria-expanded={active}
              aria-label={t(active ? "toolViews.hideMatches" : "toolViews.showMatches", { name })}
              onClick={() => setOpenPath(active ? null : file.path)}
              className={cn(
                "max-w-full rounded-md transition-[box-shadow,opacity] duration-150 hover:opacity-90 focus-ring",
                active && "ring-1 ring-primary/40",
              )}
            >
              <FileChip path={file.path} label={name} dir={dir} count={file.lines.length} />
            </button>
          );
        })}
      </div>
      <Reveal open={Boolean(open)}>
        {shown ? (
          <div className="overflow-hidden rounded-md border border-border/50 bg-muted/20 font-mono text-[11.5px] leading-5">
            <ScrollClip label={basename(shown.path)}>
              <div className="py-1">
                {shown.lines.map((hit) => (
                  <div key={hit.line} className="flex gap-3 px-2">
                    <span className="w-7 shrink-0 select-none text-right tabular-nums text-muted-foreground/70">{hit.line}</span>
                    <span className="min-w-0 whitespace-pre-wrap break-words">
                      <Hit line={hit.text} pattern={pattern} />
                    </span>
                  </div>
                ))}
              </div>
            </ScrollClip>
          </div>
        ) : null}
      </Reveal>
    </div>
  );
}

/** `grep` in its three modes, every one as file chips (count mode with counts). */
export function GrepView({ tool, args }: { tool: TimelineToolExecution; args: ToolArgs }) {
  const { t } = useTranslation("chat");
  const result = tool.result?.trim() ?? "";
  const evicted = parseEvictedToolResult(result);
  if (evicted) return <EvictedView path={evicted.path} preview={evicted.preview} />;
  const base = text(args, "path") || "/";
  const grep = parseGrep(result, args.output_mode);
  if (!grep) return result ? <Quiet>{result}</Quiet> : null;
  if (grep.mode === "count") {
    return <div className="flex flex-wrap gap-1.5">{grep.counts.map(({ path, count }) => chipFor(path, base, count))}</div>;
  }
  if (grep.mode === "content") {
    if (!grep.files.length) return <Quiet>{t("toolViews.noMatches")}</Quiet>;
    return <GrepContent files={grep.files} base={base} pattern={text(args, "pattern")} />;
  }
  if (!grep.files.length) return <Quiet>{t("toolViews.noMatches")}</Quiet>;
  return <div className="flex flex-wrap gap-1.5">{grep.files.map((path) => chipFor(path, base))}</div>;
}

/** `write_file`: the file it wrote, by type, behind a clipped preview. */
export function WriteView({ args }: { args: ToolArgs }) {
  const { t } = useTranslation("chat");
  const path = text(args, "file_path");
  const content = text(args, "content");
  const language = languageForPath(path) as string;
  const count = lines(countLines(content));
  return (
    <FilePane path={path} kind={`${language === "text" ? t("toolViews.plainText") : (KIND_NAMES[language] ?? language)} · ${count}`}>
      <Expandable label={basename(path)} unit={count}>
        <FileContent path={path} content={content} />
      </Expandable>
    </FilePane>
  );
}

/** `write_file` while its arguments stream: the file it is writing and its newest lines so far, never JSON. */
export function StreamingWrite({ argsText }: { argsText: string }) {
  const { t } = useTranslation("chat");
  const { values, closed } = partialToolArgs(argsText);
  const path = closed.has("file_path") ? values.file_path : "";
  const content = values.content ?? "";
  return (
    <FilePane
      path={path || t("toolViews.fileFallback")}
      live={path ? t("toolViews.writing", { name: basename(path) }) : t("toolViews.writingAFile")}
      kind={content ? lines(countLines(content)) : undefined}
    >
      {content ? (
        // Held at its end: lines that wrap push the oldest out at the top, never the one being written.
        <div className="flex max-h-56 flex-col justify-end overflow-hidden px-3 py-2">
          <pre className="shrink-0 whitespace-pre-wrap break-words font-mono text-xs leading-5 text-foreground/90">
            {newestLines(content, LIVE_TAIL_LINES)}
            <span aria-hidden className="ml-px inline-block h-3.5 w-[2px] translate-y-0.5 bg-primary motion-safe:animate-pulse" />
          </pre>
        </div>
      ) : (
        <div className="space-y-1.5 px-3 py-3" aria-label={t("toolViews.waitingContent")}>
          {[72, 54, 63].map((width) => (
            <div key={width} className="loading-skeleton h-2.5 rounded" style={{ width: `${width}%` }} />
          ))}
        </div>
      )}
    </FilePane>
  );
}

/**
 * `edit_file`: the lines it removes and adds — the same view whether it worked
 * or not, and building line by line while its arguments stream (`live`: its
 * newest lines only, as a file's).
 */
export function DiffView({ args, live = false }: { args: ToolArgs; live?: boolean }) {
  const { t } = useTranslation("chat");
  const path = text(args, "file_path");
  const removed = text(args, "old_string").split("\n");
  // While streaming, an edit whose new text has not begun shows its removals alone.
  const added = live && !("new_string" in args) ? [] : text(args, "new_string").split("\n");
  const row = (sign: "-" | "+", line: string, index: number) => (
    <div
      key={`${sign}${index}`}
      className={cn("flex gap-2 px-2", sign === "-" ? "bg-destructive/[0.08]" : "bg-success/[0.09]")}
    >
      <span
        aria-hidden
        className={cn("w-3 shrink-0 select-none text-center", sign === "-" ? "text-destructive" : "text-success")}
      >
        {sign === "-" ? "−" : "+"}
      </span>
      <span className="min-w-0 whitespace-pre-wrap break-words">{line || " "}</span>
    </div>
  );
  const label = t("toolViews.changesTo", { name: basename(path) });
  const rows = [
    ...removed.map((line, index) => ({ sign: "-" as const, line, index })),
    ...added.map((line, index) => ({ sign: "+" as const, line, index })),
  ];
  const changes = (
    <div className="shrink-0 py-1 font-mono text-[11.5px] leading-5" aria-label={label}>
      {(live ? rows.slice(-LIVE_TAIL_LINES) : rows).map(({ sign, line, index }) => row(sign, line, index))}
    </div>
  );
  return (
    <FilePane
      path={path}
      live={live ? t("toolViews.editing", { name: basename(path) }) : undefined}
      kind={`−${removed.length} +${added.length}${args.replace_all === true ? t("toolViews.everyOccurrence") : ""}`}
    >
      {live ? (
        <div className="flex max-h-56 flex-col justify-end overflow-hidden">{changes}</div>
      ) : (
        <ScrollClip label={label}>{changes}</ScrollClip>
      )}
    </FilePane>
  );
}
