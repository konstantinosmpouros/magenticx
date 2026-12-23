import { useFormatters } from "@/shared/hooks/useFormatters";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { Loader2, Shrink } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/shared/ui/hover-card";
import { cn, formatCompactTokens, formatModelTime } from "@/shared/lib/utils";
import type {
  ContextCompactionControl,
  ConversationStats,
  RunContextUsage,
} from "@/shared/lib/types";
import { FOOTER_BUTTON } from "@/features/chat/lib/footerButton";
import { contextLevel } from "@/features/chat/lib/contextUsage";
import { ContextBar, ContextBreakdown, ContextGlance } from "@/features/chat/components/ContextBreakdown";

// The conversation's context gauge, at the right of the composer's footer: a
// ring that shows how full the model's window is on the conversation's latest
// call.
//
// Hovering it shows a glance: the tokens and the percentage, the bar of what
// fills them and the three group totals. A click opens a small, compact panel:
//
//   Context window            Omni · gpt-5   ← who sent the call, on what model
//   43%  117K of 272K       compacts at 92%
//   ▬▬▬▬▬░░░░░░░░░░░░░░░░░░░░░╋░            ← the window: its parts, then free, notched
//   [System 1.6%] [Tools 1.3%] [Messages …]  ← one group open, System first;
//                                               every % is of the whole window
//   ■ Agent instructions        2.1K   4%    ← the open group's parts
//   7 answers · 14 calls · 321K   [Compact]  ← what was spent; the only button
//   In 312K (180K cached) · Out 9K · …         that compacts
//
// Opening the panel never compacts: the panel's own button does (or the
// /compact slash command), so a stray click can never fire a summary call.

const RADIUS = 9;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

const LEVEL_TEXT = {
  ok: "text-primary",
  high: "text-warning",
  critical: "text-destructive",
} as const;

/** The ring itself: how full the window is, coloured by how close compaction is. */
function ContextRing({
  filled,
  level,
  pulsing,
}: {
  filled: number;
  level: keyof typeof LEVEL_TEXT;
  pulsing: boolean;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cn("size-4 shrink-0 -rotate-90", pulsing && "animate-pulse motion-reduce:animate-none")}
      aria-hidden
    >
      {/* The track: a faded muted-foreground, not `muted`, which is nearly the
          hover surface's colour and vanished when the button was hovered. */}
      <circle
        cx="12"
        cy="12"
        r={RADIUS}
        fill="none"
        strokeWidth="3"
        strokeOpacity={0.35}
        className="stroke-muted-foreground"
      />
      <circle
        cx="12"
        cy="12"
        r={RADIUS}
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        className={cn(
          "stroke-current transition-[stroke-dashoffset] duration-300 ease-out motion-reduce:transition-none",
          LEVEL_TEXT[level],
        )}
        strokeDasharray={CIRCUMFERENCE}
        strokeDashoffset={CIRCUMFERENCE * (1 - filled / 100)}
      />
    </svg>
  );
}

/** The panel's one compaction button: a spinner while it runs. */
function CompactButton({ compaction }: { compaction: ContextCompactionControl }) {
  const { t } = useTranslation("chat");
  const busy = compaction.status === "compacting";
  return (
    <Button
      type="button"
      size="sm"
      variant={compaction.disabledReason ? "secondary" : "outline"}
      className="h-7 shrink-0 gap-1 rounded-lg px-2.5 text-xs"
      disabled={busy || Boolean(compaction.disabledReason)}
      onClick={compaction.compact}
    >
      {busy ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
      ) : (
        <Shrink className="h-3.5 w-3.5" aria-hidden />
      )}
      {t("context.compact")}
    </Button>
  );
}

/**
 * The conversation's context gauge, in the composer's footer: the ring alone,
 * filled as far as the model's window is on the latest call. Hovering it shows
 * the glance, a click opens the panel.
 */
export function ContextMeter({
  context,
  stats = null,
  compaction = null,
}: {
  context: RunContextUsage | null;
  stats?: ConversationStats | null;
  compaction?: ContextCompactionControl | null;
}) {
  const { t } = useTranslation("chat");
  const format = useFormatters();
  const [open, setOpen] = useState(false);
  const [hovering, setHovering] = useState(false);
  if (!context) return null;
  const percent = context.percent;
  const known = typeof percent === "number";
  const level = contextLevel(context);
  const filled = known ? Math.min(Math.max(percent, 0), 100) : 0;
  const window = context.window;
  const usage = known
    ? t("context.usagePercent", { percent })
    : t("context.usageTokens", { tokens: format.number(context.tokens) });
  const compacting = compaction?.status === "compacting";
  const label = compacting ? t("context.usageCompacting", { usage }) : usage;

  return (
    <>
      {/* The card stays shut while the panel is open: nothing left to glance at. */}
      <HoverCard open={hovering && !open} onOpenChange={setHovering} openDelay={200} closeDelay={100}>
        <HoverCardTrigger asChild>
          <button
            type="button"
            aria-label={label}
            aria-busy={compacting || undefined}
            aria-haspopup="dialog"
            onClick={() => {
              setHovering(false);
              setOpen(true);
            }}
            className={FOOTER_BUTTON}
          >
            <ContextRing filled={filled} level={level} pulsing={compacting} />
          </button>
        </HoverCardTrigger>
        <HoverCardContent side="top" align="end" sideOffset={10} collisionPadding={16} className="w-64 rounded-xl p-3">
          <div className="text-xs">
            <div className="flex items-baseline gap-1.5">
              <span className="font-semibold tabular-nums text-foreground">{formatCompactTokens(context.tokens)}</span>
              <span className="truncate tabular-nums text-muted-foreground">
                {window ? `/ ${formatCompactTokens(window)}` : ""}
                {known ? ` · ${percent}%` : ""}
              </span>
              {context.agent ? <span className="ml-auto shrink-0 text-muted-foreground">{context.agent}</span> : null}
            </div>
            {context.breakdown?.length ? <ContextGlance parts={context.breakdown} window={window} compactionPercent={context.compactionPercent} /> : null}
            <p className="mt-2 flex justify-between gap-3 border-t border-border/50 pt-2 text-[11px] text-muted-foreground">
              <span>{t("context.glanceHint")}</span>
              {context.compactionPercent ? (
                <span className="tabular-nums">{t("context.compactsAtShort", { percent: context.compactionPercent })}</span>
              ) : null}
            </p>
          </div>
        </HoverCardContent>
      </HoverCard>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[22rem] grid-cols-[minmax(0,1fr)] gap-0 overflow-hidden p-0">
          <div className="px-4 pb-3 pt-4">
            <div className="flex items-center gap-2 pr-8">
              <DialogTitle className="text-sm">{t("context.dialogTitle")}</DialogTitle>
              <span className="ml-auto truncate text-[11px] text-muted-foreground">
                {[context.agent, context.model].filter(Boolean).join(" · ")}
              </span>
            </div>
            <DialogDescription className="sr-only">{t("context.dialogDescription")}</DialogDescription>

            <div className="mt-3 flex items-baseline gap-2">
              <span
                className={cn(
                  "text-lg font-semibold leading-none tabular-nums",
                  known ? LEVEL_TEXT[level] : "text-foreground",
                )}
              >
                {known ? `${percent}%` : formatCompactTokens(context.tokens)}
              </span>
              <span className="truncate text-xs tabular-nums text-muted-foreground">
                {window
                  ? t("context.usedOf", { used: formatCompactTokens(context.tokens), window: formatCompactTokens(window) })
                  : t("context.usedUnknown")}
              </span>
              {context.compactionPercent ? (
                <span className="ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground">
                  {t("context.compactsAtShort", { percent: context.compactionPercent })}
                </span>
              ) : null}
            </div>

            {context.breakdown?.length ? (
              <>
                <ContextBar
                  parts={context.breakdown}
                  window={window}
                  compactionPercent={context.compactionPercent}
                  className="mt-2.5"
                />
                <ContextBreakdown parts={context.breakdown} window={window} />
              </>
            ) : known && window ? (
              // Without a breakdown (an answer from before it existed): how full
              // the window is, with the compaction notch.
              <div className="relative mt-2.5 py-0.5">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className={cn(
                      "h-full w-full origin-left rounded-full bg-current transition-transform duration-300 ease-out motion-reduce:transition-none",
                      LEVEL_TEXT[level],
                    )}
                    style={{ transform: `scaleX(${filled / 100})` }}
                  />
                </div>
                {context.compactionPercent ? (
                  <div
                    className="absolute inset-y-0 w-0.5 -translate-x-1/2 rounded-full bg-foreground/60"
                    style={{ left: `${Math.min(context.compactionPercent, 100)}%` }}
                    aria-hidden
                  />
                ) : null}
              </div>
            ) : null}
          </div>

          {stats || compaction ? (
            // What the conversation spent, beside the one button that compacts;
            // the details run full width under it.
            <div className="border-t border-border/50 px-4 py-2.5 text-[11px] leading-snug tabular-nums text-muted-foreground">
              <div className="flex items-center gap-3">
                <p className="min-w-0 flex-1 text-xs text-foreground/80">
                  {stats ? (
                    <>
                      {t("context.answers", { count: stats.answers })}
                      {stats.replaced ? t("context.replaced", { count: stats.replaced }) : ""}
                      {stats.modelCalls ? t("context.modelCalls", { count: stats.modelCalls }) : ""}
                    </>
                  ) : null}
                </p>
                {compaction ? <CompactButton compaction={compaction} /> : null}
              </div>
              {stats ? (
                <p className="mt-1">
                  {[
                    t("context.tokens", { value: formatCompactTokens(stats.inputTokens + stats.outputTokens) }),
                    stats.cachedInputTokens
                      ? t("context.ioCached", {
                          input: formatCompactTokens(stats.inputTokens),
                          cached: formatCompactTokens(stats.cachedInputTokens),
                          output: formatCompactTokens(stats.outputTokens),
                        })
                      : t("context.io", {
                          input: formatCompactTokens(stats.inputTokens),
                          output: formatCompactTokens(stats.outputTokens),
                        }),
                    stats.toolCalls ? t("context.toolCallsCount", { count: stats.toolCalls }) : null,
                    stats.timedCalls > 0
                      ? t("context.perCall", { value: formatModelTime(stats.modelMs / stats.timedCalls) })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              ) : null}
              {compaction?.status === "compacting" ? (
                <p className="mt-1" aria-live="polite">{t("context.compacting")}</p>
              ) : compaction?.disabledReason ? (
                <p className="mt-1">{compaction.disabledReason}</p>
              ) : null}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
