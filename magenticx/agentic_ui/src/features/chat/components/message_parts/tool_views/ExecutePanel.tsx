/**
 * A sandbox run as one dark command panel under its step's row (Cursor-like),
 * in three layers:
 *  - header: `$ command` — a long one shows its first line, cut, with "+N
 *    lines" to open the rest (capped with its own scroll past ~16 lines) —
 *    and on the right the chevron that opens the output;
 *  - middle: the output, height-animated; absent while the command waits for
 *    approval or was rejected;
 *  - footer: the sandbox's notes (files written back) on the left; how it ran
 *    and its outcome on the right (✓ Success, exit 1, Stopped: time limit…).
 * Always the terminal tokens, whatever the theme, as terminals are dark.
 * Written for this app: no shadcn / AI Elements part is a command transcript.
 */
import { useLayoutEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Check, ChevronDown } from "lucide-react";

import { Reveal } from "@/shared/ui/reveal";
import { EASE_ENTER, REVEAL_TIMING } from "@/shared/lib/motion/panels";
import { cn } from "@/shared/lib/utils";
import type { TimelineToolExecution } from "@/shared/lib/types";
import type { ToolArgs } from "@/features/chat/lib/toolPresentation";
import { executeOutcome, type ExecuteFooterTone } from "@/features/chat/lib/toolOutcome";

/** A command longer than this (or on more than one line) opens behind "+N lines". */
const LONG_COMMAND_CHARS = 90;

const TONE: Record<ExecuteFooterTone, string> = {
  ok: "text-success",
  fail: "text-destructive",
  warn: "text-warning",
  busy: "text-terminal-foreground/70",
  muted: "text-terminal-foreground/60",
};

const CONTROL =
  "touch-hit rounded text-terminal-foreground/60 transition-colors hover:bg-terminal-foreground/[0.06] hover:text-terminal-foreground focus-ring";

export function ExecutePanel({
  tool,
  args,
  approved,
}: {
  tool: TimelineToolExecution;
  args: ToolArgs | null;
  /** It ran after the user approved it ("ran after approval" rather than "auto-ran"). */
  approved: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [whole, setWhole] = useState(false);
  const reduce = useReducedMotion();
  const command = typeof args?.command === "string" ? args.command : "";
  const commandLines = command.split("\n");
  const long = commandLines.length > 1 || command.length > LONG_COMMAND_CHARS;
  const more =
    commandLines.length > 1 ? `+${commandLines.length - 1} ${commandLines.length === 2 ? "line" : "lines"}` : "more";
  const outcome = executeOutcome(tool);
  // Leading blank lines go; leading spaces stay (a table's first header cell is indented).
  const stdout = outcome.stdout.replace(/^\n+/, "").trimEnd();
  const stderr = outcome.stderr.replace(/^\n+/, "").trimEnd();
  const finished = tool.state === "output-available";
  const canOpen = Boolean(stdout || stderr || outcome.evicted) || finished;
  const how = !finished ? null : approved ? "ran after approval" : tool.approval ? null : "auto-ran";

  // The command's height follows its text (one cut line ↔ all of it), animated.
  const commandRef = useRef<HTMLDivElement>(null);
  const [commandHeight, setCommandHeight] = useState<number | "auto">("auto");
  useLayoutEffect(() => {
    const el = commandRef.current;
    if (!el) return;
    const measure = () => setCommandHeight(el.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-border/40 bg-terminal text-terminal-foreground shadow-sm">
      <div className="flex items-start gap-2 px-3 py-2 font-mono text-xs leading-5">
        <span aria-hidden className="shrink-0 select-none text-terminal-prompt">
          $
        </span>
        <motion.div
          initial={false}
          animate={{ height: commandHeight }}
          transition={{ duration: reduce ? 0 : REVEAL_TIMING.open, ease: EASE_ENTER }}
          className="min-w-0 flex-1 overflow-hidden"
        >
          <div ref={commandRef}>
            {long && !whole ? (
              <code className="block truncate" title={command}>
                {commandLines[0]}
                {commandLines.length > 1 ? " …" : ""}
              </code>
            ) : (
              <code className="scrollbar-muted block max-h-80 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words">
                {command}
              </code>
            )}
          </div>
        </motion.div>
        <span className="flex shrink-0 items-center gap-1 font-sans">
          {long ? (
            <button
              type="button"
              onClick={() => setWhole((value) => !value)}
              aria-expanded={whole}
              aria-label={whole ? "Show the command's first line only" : "Show the whole command"}
              className={cn(CONTROL, "px-1 text-[11px]")}
            >
              {whole ? "less" : more}
            </button>
          ) : null}
          {canOpen ? (
            <button
              type="button"
              onClick={() => setOpen((value) => !value)}
              aria-label={open ? "Hide the output" : "Show the output"}
              aria-expanded={open}
              className={cn(CONTROL, "flex size-5 items-center justify-center")}
            >
              <ChevronDown
                aria-hidden
                className={cn("size-3.5", !reduce && "transition-transform duration-200", open && "rotate-180")}
              />
            </button>
          ) : null}
        </span>
      </div>
      <Reveal open={open && canOpen}>
        <div className="scrollbar-muted max-h-72 overflow-auto border-t border-terminal-foreground/10 px-3 py-2 font-mono text-xs leading-5">
          {outcome.evicted ? (
            <p className="mb-1 font-sans text-terminal-foreground/70">
              Output too large — saved to <span className="text-terminal-foreground">{outcome.evicted.path}</span>. Start
              and end:
            </p>
          ) : null}
          {/* Columns kept (a table stays a table): long lines scroll sideways. */}
          <pre className="m-0 w-max min-w-full whitespace-pre">
            {stdout ? <span>{stdout}</span> : null}
            {stdout && stderr ? "\n" : null}
            {stderr ? <span className="text-destructive">{stderr}</span> : null}
            {!stdout && !stderr && !outcome.evicted ? (
              <span className="italic text-terminal-foreground/50">(no output)</span>
            ) : null}
          </pre>
        </div>
      </Reveal>
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-terminal-foreground/10 px-3 py-1 text-[11px]">
        {outcome.notes.length ? (
          <span className="min-w-[7rem] flex-1 truncate text-terminal-foreground/60">{outcome.notes.join(" · ")}</span>
        ) : null}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {how ? <span className="text-terminal-foreground/45">{how}</span> : null}
          <span className={cn("flex items-center gap-1 font-medium", TONE[outcome.footer.tone])}>
            {outcome.footer.tone === "ok" ? <Check aria-hidden className="size-3" strokeWidth={3} /> : null}
            {outcome.footer.tone === "busy" ? (
              <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-current" />
            ) : null}
            {outcome.footer.text}
          </span>
        </span>
      </div>
    </div>
  );
}
