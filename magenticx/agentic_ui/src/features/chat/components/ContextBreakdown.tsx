// What fills the context: the latest call's prompt split into its parts —
// instructions, tool definitions, skills, memory, sub-agents and the
// conversation — in three groups (System, Tools, Messages).
//
// Every share is of the model's whole context window, like the gauge itself:
// the parts add up to the gauge's percentage (Skills 2.7K of 1M is 0.3%), and
// the bar is the window — the parts drawn in turn from the left, the rest
// empty, the compaction notch on it. Without a known window the shares fall
// back to the context's own total.
//
// Two views of the same numbers:
// * `ContextBreakdown` (the panel): the three groups as tiles — one open at a
//   time, System first — and the open group's parts.
// * `ContextGlance` (the sidebar row's hover card): the bar and the three
//   group totals, nothing to click.
//
// Written from scratch: a single stacked share bar with a legend, and the
// prebuilt chart components (shadcn's charts) would bring Recharts in for one
// bar. Colours come from the theme's chart tokens (`--chart-1/3/4/5`) and the
// foreground, never raw hex, so every theme and both modes draw it.
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useFormatters } from "@/shared/hooks/useFormatters";
import { cn, formatCompactTokens } from "@/shared/lib/utils";
import type { ContextPart, ContextPartName } from "@/shared/lib/types";

// One hue per family, so neighbours never blur: the instructions in chart-1,
// memory and skills in chart-5 / chart-3, the tool definitions and sub-agents
// in chart-4, the conversation in shades of the foreground. chart-2 is left
// out: several themes make it a blue next to chart-1's.
const PART_COLOR: Record<ContextPartName, string> = {
  instructions: "hsl(var(--chart-1))",
  platform: "hsl(var(--chart-1) / 0.55)",
  personalization: "hsl(var(--chart-1) / 0.3)",
  memory: "hsl(var(--chart-5))",
  skills: "hsl(var(--chart-3))",
  tools: "hsl(var(--chart-4))",
  mcp: "hsl(var(--chart-4) / 0.6)",
  subagents: "hsl(var(--chart-4) / 0.35)",
  messages: "hsl(var(--foreground) / 0.7)",
  replies: "hsl(var(--foreground) / 0.45)",
  tool_results: "hsl(var(--foreground) / 0.28)",
  summary: "hsl(var(--foreground) / 0.15)",
};

type GroupKey = "system" | "tools" | "messages";

/** The three groups, in display order; the first part's colour is the group's. */
const GROUPS: { key: GroupKey; parts: ContextPartName[] }[] = [
  { key: "system", parts: ["instructions", "platform", "personalization", "memory", "skills"] },
  { key: "tools", parts: ["tools", "mcp", "subagents"] },
  { key: "messages", parts: ["messages", "replies", "tool_results", "summary"] },
];

type Measured = {
  /** What the shares are of: the window, or the context's total without one. */
  base: number;
  total: number;
  tokensOf: Map<ContextPartName, number>;
  groups: { key: GroupKey; tokens: number; parts: ContextPartName[] }[];
};

function measure(parts: ContextPart[], window?: number): Measured {
  const tokensOf = new Map(parts.map((part) => [part.part, part.tokens]));
  const total = parts.reduce((sum, part) => sum + part.tokens, 0);
  const groups = GROUPS.map((group) => {
    const present = group.parts.filter((part) => (tokensOf.get(part) ?? 0) > 0);
    return { key: group.key, parts: present, tokens: present.reduce((sum, part) => sum + (tokensOf.get(part) ?? 0), 0) };
  });
  return { base: window && window > 0 ? window : total, total, tokensOf, groups };
}

/**
 * A share of `base`: "34%", one decimal under 10% ("2.3%", "0.3%"), and
 * "<0.1%" for a sliver that would round to nothing.
 */
function useShare(base: number) {
  const { t } = useTranslation("chat");
  const format = useFormatters();
  return (tokens: number) => {
    const fraction = base > 0 ? tokens / base : 0;
    if (fraction > 0 && fraction < 0.001) return t("context.breakdown.tiny");
    return format.percent(fraction, fraction < 0.1 ? 1 : 0);
  };
}

/**
 * The window as a bar: the parts side by side from the left, each as wide as
 * its share of the window (at least a sliver, so none vanishes), the rest
 * empty, and the notch where the summarizer compacts.
 */
export function ContextBar({
  parts,
  window,
  compactionPercent,
  className,
}: {
  parts: ContextPart[];
  window?: number;
  compactionPercent?: number;
  className?: string;
}) {
  const { t } = useTranslation("chat");
  const { base, total } = measure(parts, window);
  const share = useShare(base);
  if (total <= 0) return null;
  return (
    <div className={cn("relative py-0.5", className)}>
      <div
        className="flex h-2 w-full gap-px overflow-hidden rounded-full bg-muted"
        role="img"
        aria-label={parts.map((part) => `${t(`context.parts.${part.part}`)} ${share(part.tokens)}`).join(", ")}
      >
        {parts.map((part) => (
          <span
            key={part.part}
            className="h-full min-w-[2px] first:rounded-l-full"
            style={{ width: `${(100 * part.tokens) / base}%`, backgroundColor: PART_COLOR[part.part] }}
          />
        ))}
      </div>
      {window && compactionPercent ? (
        // The notch stands proud of the track so it reads as a marker.
        <div
          className="absolute inset-y-0 w-0.5 -translate-x-1/2 rounded-full bg-foreground/60"
          style={{ left: `${Math.min(compactionPercent, 100)}%` }}
          aria-hidden
        />
      ) : null}
    </div>
  );
}

function Swatch({ part, small = false }: { part: ContextPartName; small?: boolean }) {
  return (
    <span
      className={cn("shrink-0 rounded-[2px]", small ? "size-1.5" : "size-2")}
      style={{ backgroundColor: PART_COLOR[part] }}
      aria-hidden
    />
  );
}

/** One line of a list: swatch, name, tokens, share. */
function Line({ part, label, tokens, share }: { part: ContextPartName; label: string; tokens: number; share: string }) {
  return (
    <li className="flex items-center gap-2 py-[3px] text-[13px]">
      <Swatch part={part} />
      <span className="min-w-0 flex-1 truncate text-foreground">{label}</span>
      <span className="tabular-nums text-foreground">{formatCompactTokens(tokens)}</span>
      <span className="w-9 text-right text-[11px] tabular-nums text-muted-foreground">{share}</span>
    </li>
  );
}

/** The panel's breakdown: the three groups as tiles, one open (System first), and its parts. */
export function ContextBreakdown({ parts, window }: { parts: ContextPart[]; window?: number }) {
  const { t } = useTranslation("chat");
  const { base, total, tokensOf, groups } = measure(parts, window);
  const share = useShare(base);
  const present = groups.filter((group) => group.tokens > 0);
  const [picked, setPicked] = useState<GroupKey | null>(null);
  if (total <= 0) return null;
  const open = present.find((group) => group.key === picked) ?? present[0];

  return (
    <div data-testid="context-breakdown">
      <div className="mt-2.5 grid grid-cols-3 gap-1.5" role="group" aria-label={t("context.breakdown.title")}>
        {groups.map((group) => {
          const active = group.key === open?.key;
          return (
            <button
              key={group.key}
              type="button"
              aria-pressed={active}
              disabled={group.tokens === 0}
              onClick={() => setPicked(group.key)}
              className={cn(
                "rounded-lg border px-2 py-1.5 text-left transition-colors duration-150 focus-ring disabled:opacity-50",
                active
                  ? "border-primary/60 bg-primary/5"
                  : "border-border/60 [@media(hover:hover)]:hover:bg-muted/50",
              )}
            >
              <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <Swatch part={GROUPS.find((g) => g.key === group.key)!.parts[0]} small />
                {t(`context.groups.${group.key}`)}
              </span>
              <span className="mt-0.5 block text-[13px] font-semibold tabular-nums text-foreground">
                {formatCompactTokens(group.tokens)}
              </span>
              <span className="block text-[11px] tabular-nums text-muted-foreground">{share(group.tokens)}</span>
            </button>
          );
        })}
      </div>
      {open ? (
        <ul className="mt-2" aria-label={t(`context.groups.${open.key}`)}>
          {open.parts.map((part) => (
            <Line
              key={part}
              part={part}
              label={t(`context.parts.${part}`)}
              tokens={tokensOf.get(part) ?? 0}
              share={share(tokensOf.get(part) ?? 0)}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** The hover card's glance: the bar and the three group totals. */
export function ContextGlance({
  parts,
  window,
  compactionPercent,
}: {
  parts: ContextPart[];
  window?: number;
  compactionPercent?: number;
}) {
  const { t } = useTranslation("chat");
  const { base, total, groups } = measure(parts, window);
  const share = useShare(base);
  if (total <= 0) return null;
  return (
    <>
      <ContextBar parts={parts} window={window} compactionPercent={compactionPercent} className="mt-2" />
      <ul className="mt-2">
        {groups
          .filter((group) => group.tokens > 0)
          .map((group) => (
            <Line
              key={group.key}
              part={GROUPS.find((g) => g.key === group.key)!.parts[0]}
              label={t(`context.groups.${group.key}`)}
              tokens={group.tokens}
              share={share(group.tokens)}
            />
          ))}
      </ul>
    </>
  );
}
