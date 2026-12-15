/**
 * A sandbox run as ONE terminal panel that is its whole chain-of-thought step
 * (Cursor-like) — no row above it and no footer:
 *  - header: `>_`, what the command is for, the programs it runs (muted); on
 *    the right a status only when it is not a plain success (Running…, Needs
 *    approval, exit 1, Stopped: time limit, Declined…), the duration and the
 *    chevron that opens the output;
 *  - `$ command`, wrapping; a long one clamps to six lines behind "Show all ·
 *    N lines" (height-animated);
 *  - the output right below in the same panel, stderr red, then the sandbox's
 *    notes (files written back) as a muted last line. It opens by itself while
 *    the command runs and shows what it prints as it prints it (its newest
 *    500 lines, following the end unless the reader scrolled up); the result
 *    replaces that. Settled, the chevron opens it.
 * Always the terminal tokens, whatever the theme, as terminals are dark.
 * Written for this app: no shadcn / AI Elements part is a command transcript.
 */
import { Trans, useTranslation } from "react-i18next";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ChevronDown, Loader2, Terminal } from "lucide-react";

import { Reveal } from "@/shared/ui/reveal";
import { EASE_ENTER, REVEAL_TIMING } from "@/shared/lib/motion/panels";
import { cn } from "@/shared/lib/utils";
import type { TimelineLiveOutput, TimelineToolExecution } from "@/shared/lib/types";
import type { ToolArgs } from "@/features/chat/lib/toolPresentation";
import {
  commandPrograms,
  executeOutcome,
  executeTitle,
  type ExecuteStatusTone,
} from "@/features/chat/lib/toolOutcome";

/** The command's line height (`leading-5`) and how many lines show before "Show all". */
const COMMAND_LINE_PX = 20;
const COMMAND_CLAMP_LINES = 6;

/** How close to the bottom still counts as "at the end" (rounding, a last half line). */
const FOLLOW_SLACK_PX = 12;

/** The most lines of live output drawn at once (the newest ones). */
const LIVE_RENDER_LINES = 500;

/** The newest `LIVE_RENDER_LINES` lines of a running command's output, by stream. */
function liveTail(runs: TimelineLiveOutput[]): TimelineLiveOutput[] {
  const kept: TimelineLiveOutput[] = [];
  let lines = 0;
  for (let index = runs.length - 1; index >= 0 && lines < LIVE_RENDER_LINES; index -= 1) {
    const run = runs[index];
    const parts = run.text.split("\n");
    const room = LIVE_RENDER_LINES - lines;
    const text = parts.length > room ? parts.slice(parts.length - room).join("\n") : run.text;
    lines += Math.min(parts.length, room);
    kept.unshift({ stream: run.stream, text });
  }
  return kept;
}

const TONE: Record<ExecuteStatusTone, string> = {
  ok: "text-success",
  fail: "text-destructive",
  warn: "text-warning",
  busy: "text-terminal-foreground/70",
  muted: "text-terminal-foreground/60",
};

const CONTROL =
  "touch-hit rounded text-terminal-foreground/60 transition-colors hover:bg-terminal-foreground/[0.06] hover:text-terminal-foreground focus-ring";

/** Where the step's approval stands, as the chain of thought reads it. */
export type ExecuteApprovalFace = "pending" | "decision-sent" | "approved" | "rejected" | null;

export function ExecutePanel({
  tool,
  args,
  face,
  duration,
}: {
  tool: TimelineToolExecution;
  /** The call's arguments; while they stream, the values written so far. */
  args: ToolArgs | null;
  face: ExecuteApprovalFace;
  /** "2.4s", or null while it runs. */
  duration: string | null;
}) {
  const { t } = useTranslation("chat");
  const reduce = useReducedMotion();
  const command = typeof args?.command === "string" ? args.command : "";
  const title = executeTitle(args);
  const programs = commandPrograms(command).join(", ");
  const outcome = executeOutcome(tool);
  // Leading blank lines go; leading spaces stay (a table's first header cell is indented).
  const stdout = outcome.stdout.replace(/^\n+/, "").trimEnd();
  const stderr = outcome.stderr.replace(/^\n+/, "").trimEnd();
  const running = tool.state === "input-streaming" || tool.state === "input-available";
  const live = useMemo(() => (running && tool.liveOutput?.length ? liveTail(tool.liveOutput) : null), [running, tool.liveOutput]);
  const hasOutput = Boolean(live || stdout || stderr || outcome.evicted || outcome.notes.length);
  const canOpen = hasOutput || running || tool.state === "output-available";
  // Open by itself while it runs; the user's choice wins once they made one.
  const [openChoice, setOpen] = useState<boolean | null>(null);
  const open = openChoice ?? (running || tool.state === "output-error");

  const status =
    face === "decision-sent"
      ? { tone: "muted" as const, text: t("toolViews.decisionSent") }
      : outcome.status.tone === "ok"
        ? null
        : outcome.status;

  // The command clamps to six lines; its height follows (clamped ↔ all of it), animated.
  const [whole, setWhole] = useState(false);
  const commandRef = useRef<HTMLElement>(null);
  const [fullHeight, setFullHeight] = useState(0);
  useLayoutEffect(() => {
    const el = commandRef.current;
    if (!el) return;
    const measure = () => setFullHeight(el.scrollHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Live output follows its end while the reader is at the bottom; scrolling
  // up stops that until they scroll back down (or take the "Jump to latest").
  const outputRef = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  useLayoutEffect(() => {
    const el = outputRef.current;
    if (el && live && following) el.scrollTop = el.scrollHeight;
  }, [live, following]);
  const onOutputScroll = () => {
    const el = outputRef.current;
    if (!el) return;
    // Our own jump to the end lands at the bottom too, so it never stops following.
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_SLACK_PX;
    if (atBottom !== following) setFollowing(atBottom);
  };

  const clampPx = COMMAND_LINE_PX * COMMAND_CLAMP_LINES;
  const long = fullHeight > clampPx + COMMAND_LINE_PX / 2;
  // The script's own lines; a long one-liner counts its wrapped lines instead.
  const scriptLines = command.split("\n").length;
  const lineTotal = scriptLines > 1 ? scriptLines : Math.round(fullHeight / COMMAND_LINE_PX);

  return (
    <div
      // Interactive inside the chain of thought's collapsed peek too (scroll, open/close).
      data-peek-interactive
      className={cn(
        "min-w-0 overflow-hidden rounded-lg border border-border/40 bg-terminal text-terminal-foreground shadow-sm",
        face === "rejected" && "opacity-70",
      )}
    >
      {canOpen ? (
        // The whole header row opens and closes the output (a real button:
        // Enter / Space, focus ring); the command's "Show all" has its own.
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="group flex min-h-8 w-full items-center gap-2 px-3 pt-2 text-left text-xs transition-colors hover:bg-terminal-foreground/[0.04] focus-ring"
        >
          <Terminal aria-hidden className="size-3.5 shrink-0 text-terminal-foreground/60" />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-medium text-terminal-foreground">{title}</span>
            {programs ? <span className="ml-2 text-terminal-foreground/50">{programs}</span> : null}
          </span>
          {status ? (
            face === "pending" ? (
              <span className="shrink-0 rounded-full bg-warning/15 px-2 py-px text-[11px] font-medium text-warning">
                {status.text}
              </span>
            ) : (
              <span className={cn("flex shrink-0 items-center gap-1 text-[11px] font-medium", TONE[status.tone])}>
                {status.tone === "busy" ? (
                  <Loader2 aria-hidden className={cn("size-3", !reduce && "animate-spin")} />
                ) : null}
                {status.text}
              </span>
            )
          ) : null}
          {duration ? (
            <span className="shrink-0 text-[11px] tabular-nums text-terminal-foreground/45">{duration}</span>
          ) : null}
          <span className="sr-only">{open ? t("toolViews.hideOutput") : t("toolViews.showOutput")}</span>
          <ChevronDown
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-terminal-foreground/60 group-hover:text-terminal-foreground",
              !reduce && "transition-transform duration-200",
              open && "rotate-180",
            )}
          />
        </button>
      ) : (
        <div className="flex min-h-8 items-center gap-2 px-3 pt-2 text-xs">
          <Terminal aria-hidden className="size-3.5 shrink-0 text-terminal-foreground/60" />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-medium text-terminal-foreground">{title}</span>
            {programs ? <span className="ml-2 text-terminal-foreground/50">{programs}</span> : null}
          </span>
          {status ? (
            face === "pending" ? (
              <span className="shrink-0 rounded-full bg-warning/15 px-2 py-px text-[11px] font-medium text-warning">
                {status.text}
              </span>
            ) : (
              <span className={cn("flex shrink-0 items-center gap-1 text-[11px] font-medium", TONE[status.tone])}>
                {status.tone === "busy" ? (
                  <Loader2 aria-hidden className={cn("size-3", !reduce && "animate-spin")} />
                ) : null}
                {status.text}
              </span>
            )
          ) : null}
          {duration ? (
            <span className="shrink-0 text-[11px] tabular-nums text-terminal-foreground/45">{duration}</span>
          ) : null}
        </div>
      )}

      <div className="flex items-start gap-2 px-3 pt-1.5 pb-2 font-mono text-xs leading-5">
        <span aria-hidden className="shrink-0 select-none text-terminal-prompt">
          $
        </span>
        <div className="min-w-0 flex-1">
          <motion.div
            initial={false}
            animate={{ height: long && !whole ? clampPx : fullHeight || "auto" }}
            transition={{ duration: reduce ? 0 : REVEAL_TIMING.open, ease: EASE_ENTER }}
            className="overflow-hidden"
          >
            <code ref={commandRef} className="block whitespace-pre-wrap break-words">
              {command}
              {tool.state === "input-streaming" ? (
                <span aria-hidden className="ml-px inline-block h-3 w-[2px] translate-y-0.5 animate-pulse bg-terminal-prompt" />
              ) : null}
            </code>
          </motion.div>
          {long ? (
            <button
              type="button"
              onClick={() => setWhole((value) => !value)}
              aria-expanded={whole}
              className={cn(CONTROL, "mt-0.5 px-1 font-sans text-[11px]")}
            >
              {whole ? t("toolViews.showLess") : t("toolViews.showAllLines", { lines: t("toolViews.lines", { count: lineTotal }) })}
            </button>
          ) : null}
        </div>
      </div>

      {face === "rejected" && tool.approval?.reason ? (
        <p className="px-3 pb-2 text-[11px] text-terminal-foreground/50">
          {t("toolViews.youDeclined", { reason: tool.approval.reason.replace(/[.\s]+$/, "") })}
        </p>
      ) : null}
      <Reveal open={open && hasOutput}>
        <div className="relative">
        <div
          ref={outputRef}
          onScroll={onOutputScroll}
          className="scrollbar-muted max-h-72 overflow-auto overscroll-contain px-3 pb-2 font-mono text-xs leading-5 text-terminal-foreground/65"
        >
          {live ? (
            <pre className="m-0 w-max min-w-full whitespace-pre">
              {live.map((run, index) => (
                <span key={index} className={run.stream === "stderr" ? "text-destructive" : undefined}>
                  {run.text}
                </span>
              ))}
            </pre>
          ) : null}
          {outcome.evicted ? (
            <p className="mb-1 font-sans">
              <Trans
                t={t}
                i18nKey="toolViews.evictedLead"
                values={{ path: outcome.evicted.path }}
                components={{ path: <span className="text-terminal-foreground" /> }}
              />
            </p>
          ) : null}
          {!live && (stdout || stderr) ? (
            // Columns kept (a table stays a table): long lines scroll sideways.
            <pre className="m-0 w-max min-w-full whitespace-pre">
              {stdout ? <span>{stdout}</span> : null}
              {stdout && stderr ? "\n" : null}
              {stderr ? <span className="text-destructive">{stderr}</span> : null}
            </pre>
          ) : null}
          {outcome.notes.length ? (
            <p className="mt-1 truncate font-sans text-[11px] text-terminal-foreground/50">{outcome.notes.join(" · ")}</p>
          ) : null}
        </div>
        {live && !following ? (
          <button
            type="button"
            onClick={() => setFollowing(true)}
            className="absolute right-3 bottom-2 rounded-full border border-terminal-foreground/15 bg-terminal px-2 py-0.5 font-sans text-[11px] text-terminal-foreground/80 shadow-sm transition-colors hover:text-terminal-foreground focus-ring touch-hit"
          >
            {t("toolViews.jumpToLatest")}
          </button>
        ) : null}
        </div>
      </Reveal>
      {open && !hasOutput && tool.state === "output-available" ? (
        <p className="px-3 pb-2 font-mono text-xs italic text-terminal-foreground/45">{t("toolViews.noOutput")}</p>
      ) : null}
    </div>
  );
}
