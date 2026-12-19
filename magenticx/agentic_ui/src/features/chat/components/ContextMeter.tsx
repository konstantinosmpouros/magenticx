import { useFormatters } from "@/shared/hooks/useFormatters";
import { useTranslation } from "react-i18next";
import { useState, type ReactNode } from "react";
import { Loader2, Shrink } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";
import { cn, formatCompactTokens, formatModelTime } from "@/shared/lib/utils";
import type {
  ContextCompactionControl,
  ConversationStats,
  RunContextUsage,
} from "@/shared/lib/types";
import { contextLevel } from "@/features/chat/lib/contextUsage";
import { ContextBar, ContextBreakdown, ContextGlance } from "@/features/chat/components/ContextBreakdown";

// The conversation's context gauge, in the sidebar just above the profile.
// The ring and the percentage under it show how full the model's window is on
// the conversation's latest call; the sidebar draws the row around them like
// its other rows (`renderTrigger`: the icon pinned at the same place on the
// collapsed rail and the open sidebar, which adds "Context" and the tokens).
//
// Hovering the row shows a glance (`glance`, the sidebar's hover card): the
// tokens, the bar of what fills them and the three group totals. A click
// opens a small, compact panel:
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
      className={cn("h-[18px] w-[18px] shrink-0 -rotate-90", pulsing && "animate-pulse motion-reduce:animate-none")}
      aria-hidden
    >
      {/* The track: a faded muted-foreground, not `muted`, which is nearly the
          hover surface's colour and vanished when the sidebar row was hovered. */}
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

/** What the sidebar needs to draw the gauge's row like its other rows. */
export type ContextTrigger = {
  /** The ring with the percentage under it: the row's 36px icon. */
  icon: ReactNode;
  /** "Context", or "Compacting…" while it runs. */
  title: string;
  /** "117K / 272K tokens". */
  detail: string;
  /** The accessible name: how full it is, and whether it is compacting. */
  ariaLabel: string;
  busy: boolean;
  /** Opens the panel. */
  onOpen: () => void;
  /** The hover card's content; null while the panel is open (nothing to glance at). */
  glance: ReactNode | null;
};

export type RenderContextTrigger = (trigger: ContextTrigger) => ReactNode;

/** Without a sidebar to draw it (tests, a page of its own): a plain button. */
const defaultTrigger: RenderContextTrigger = ({ icon, title, detail, ariaLabel, busy, onOpen }) => (
  <button
    type="button"
    aria-label={ariaLabel}
    aria-busy={busy || undefined}
    aria-haspopup="dialog"
    onClick={onOpen}
    className="flex items-center gap-2 rounded-xl px-1.5 text-left text-muted-foreground focus-ring"
  >
    {icon}
    <span className="flex min-w-0 flex-col leading-tight">
      <span className="truncate text-sm text-foreground">{title}</span>
      <span className="truncate text-xs tabular-nums">{detail}</span>
    </span>
  </button>
);

export function ContextMeter({
  context,
  stats = null,
  compaction = null,
  renderTrigger = defaultTrigger,
}: {
  context: RunContextUsage | null;
  stats?: ConversationStats | null;
  compaction?: ContextCompactionControl | null;
  /** Draws the row that opens the panel; the sidebar passes its own. */
  renderTrigger?: RenderContextTrigger;
}) {
  const { t } = useTranslation("chat");
  const format = useFormatters();
  const [open, setOpen] = useState(false);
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
  const tokensLine = window
    ? t("context.tokensOf", { used: formatCompactTokens(context.tokens), window: formatCompactTokens(window) })
    : t("context.tokens", { value: formatCompactTokens(context.tokens) });

  return (
    <>
      {renderTrigger({
        icon: (
          // A 36px box like every sidebar icon, so the row pins it in place:
          // the ring, the percentage under it.
          <span className="grid size-9 shrink-0 place-items-center">
            <span className="flex flex-col items-center gap-px">
              <ContextRing filled={filled} level={level} pulsing={compacting} />
              {known ? (
                <span
                  className={cn(
                    "text-[10px] font-semibold leading-none tabular-nums",
                    LEVEL_TEXT[level],
                  )}
                >
                  {Math.round(percent)}%
                </span>
              ) : null}
            </span>
          </span>
        ),
        title: compacting ? t("context.titleCompacting") : t("context.title"),
        detail: tokensLine,
        ariaLabel: label,
        busy: compacting,
        onOpen: () => setOpen(true),
        glance: open ? null : (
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
        ),
      })}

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
