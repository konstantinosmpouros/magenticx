import { useState, type MouseEvent, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowUpRight, ChevronDown, Command } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import { serverStatus } from "@/shared/lib/mcpStatus";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import { McpStatusDot } from "@/shared/ui/McpStatusDot";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import { BUILT_IN_GROUP, type ToolGroupRow, type VisibleGroup } from "@/features/agents/lib/toolGroups";
import { ICON_BUTTON } from "@/shared/lib/consts/panel";

/**
 * The pieces both of the builder's tool lists are drawn from — Tools ("may the
 * agent use it?") and Approvals ("does it ask first?") — so the two tabs look
 * and behave the same: the eyebrow headings, the filter line, and the card of
 * one source (an MCP server or the built-ins) with its rows.
 *
 * A card has a logo (a server's with its status dot), its name, a line ("host ·
 * 3 of 46 on" / "2 of 3 ask"), one switch for every row it may move (half-filled
 * when only some are on) and an arrow that opens its rows: first five, then
 * "Show all N tools". A row is the tool's name, its description on up to two
 * lines and a switch; a held row (`locked`) shows a greyed switch and says why
 * at the head of its line. A server that can't be used now says so with a link
 * to Plugins and can't be switched.
 *
 * Written here rather than taken from shadcn: it is the Plugins page's server
 * row brought into the inspector, and nothing ready-made has the partial
 * whole-group switch.
 */

/** Rows listed in a closed-up card before "Show all N tools". */
const FIRST_TOOLS = 5;

/** A section's eyebrow ("MCP SERVERS") with its count at the right ("3 used"). */
export function Eyebrow({ title, aside }: { title: string; aside?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 px-1">
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{title}</p>
      {aside !== undefined && aside !== null ? (
        <p className="text-xs tabular-nums text-muted-foreground">{aside}</p>
      ) : null}
    </div>
  );
}

/** The line above the cards naming the active filters, with Clear. */
export function FilterSummary({ words, count, onClear }: { words: string[]; count: number; onClear: () => void }) {
  const { t } = useTranslation("agents");
  if (!words.length) return null;
  return (
    <div className="-mt-1 flex items-baseline justify-between gap-3 px-1 text-xs">
      <p className="min-w-0 text-muted-foreground">
        {t("tools.filterSummary", { words: words.join(" · "), count })}
      </p>
      <button
        type="button"
        onClick={onClear}
        className="flex-shrink-0 font-medium text-primary hover:underline focus-ring"
      >
        {t("tools.clear")}
      </button>
    </div>
  );
}

export type GroupSwitchState = "on" | "some" | "off";

/** One source's card: its header, and its rows when open. */
export function ToolGroupCard({
  group,
  query,
  open,
  onToggleOpen,
  word,
  rowLabel,
  groupLabel,
  onSetRows,
  onSetGroup = onSetRows,
  busyRowKey = null,
  busy = false,
  pluginsHref,
  onOpenPlugins,
}: {
  group: VisibleGroup;
  query: string;
  open: boolean;
  onToggleOpen: () => void;
  /** The count's kind: "3 of 46 on" (`on`), "2 of 3 ask" (`ask`). */
  word: "on" | "ask";
  /** A row switch's accessible name, from the row and its state. */
  rowLabel: (row: ToolGroupRow) => string;
  /** The card switch's accessible name, from its state. */
  groupLabel: (state: GroupSwitchState) => string;
  /** Switch these rows on or off. */
  onSetRows: (keys: string[], on: boolean) => void;
  /** The card switch's own handler (one batch request), when it isn't `onSetRows`. */
  onSetGroup?: (keys: string[], on: boolean) => void;
  /** The row being saved: only its switch goes busy. */
  busyRowKey?: string | null;
  /** The card switch is being saved. */
  busy?: boolean;
  pluginsHref?: string;
  onOpenPlugins?: (event: MouseEvent) => void;
}) {
  const { t } = useTranslation("agents");
  const reduceMotion = useReducedMotion();
  const [showAll, setShowAll] = useState(false);
  const { server, block, rows } = group;
  const total = rows.length;
  const on = rows.filter((row) => row.on).length;
  // The card switch moves only the rows the user may move; held ones stay.
  const movable = rows.filter((row) => !row.locked);
  const basis = movable.length ? movable : rows;
  const basisOn = basis.filter((row) => row.on).length;
  const state: GroupSwitchState = basisOn === 0 ? "off" : basisOn === basis.length ? "on" : "some";
  // Narrowed by a search or filter, every match shows; else the first few.
  const list = group.narrowed || showAll ? group.visible : group.visible.slice(0, FIRST_TOOLS);
  const hidden = group.visible.length - list.length;
  const panelId = `tool-group-${group.id}`;
  const builtin = group.id === BUILT_IN_GROUP;
  const line =
    group.subtitle ??
    [group.host, word === "on" ? t("tools.card.countOn", { on, total }) : t("tools.card.countAsk", { on, total })]
      .filter(Boolean)
      .join(" · ");

  return (
    <li className="overflow-hidden rounded-2xl border border-border/60 bg-background/50">
      <div className="flex items-center gap-3 px-3.5 py-3">
        {server ? (
          <span className="relative flex-shrink-0">
            <McpServerTile host={server.logoHost} name={server.name} />
            <McpStatusDot status={block?.status ?? serverStatus(server)} overlay />
          </span>
        ) : !builtin ? (
          // A server the definition names that isn't among yours: its initial, no status.
          <McpServerTile name={group.name} />
        ) : (
          <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-[10px] bg-muted text-muted-foreground">
            <Command className="h-4 w-4" aria-hidden />
          </span>
        )}
        <button
          type="button"
          onClick={onToggleOpen}
          aria-expanded={open}
          aria-controls={panelId}
          className="min-w-0 flex-1 rounded-md text-left focus-ring"
        >
          <span className="block truncate text-sm font-semibold text-foreground">{group.name}</span>
          {!block ? <span className="block truncate text-xs tabular-nums text-muted-foreground">{line}</span> : null}
        </button>
        <GroupSwitch
          state={state}
          disabled={Boolean(block) || movable.length === 0}
          busy={busy}
          label={groupLabel(state)}
          onToggle={() =>
            onSetGroup(
              movable.map((row) => row.key),
              state !== "on",
            )
          }
        />
        <button
          type="button"
          onClick={onToggleOpen}
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={
            builtin
              ? open
                ? t("tools.card.hideBuiltIn")
                : t("tools.card.showBuiltIn")
              : open
                ? t("tools.card.hideServer", { name: group.name })
                : t("tools.card.showServer", { name: group.name })
          }
          className={ICON_BUTTON}
        >
          <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      </div>
      {block ? (
        // The status word and its fix sit under the name, outside the open button: a link in a button is invalid.
        <p className="-mt-2 flex flex-wrap items-center gap-x-1.5 pb-3 pl-[3.875rem] pr-3.5 text-xs">
          <span
            className={cn(
              "font-medium",
              block.status.tone === "attention" && "text-warning",
              block.status.tone === "error" && "text-destructive",
              block.status.tone === "neutral" && "text-muted-foreground",
              block.status.tone === "ok" && "text-success",
            )}
          >
            {block.label}
          </span>
          {pluginsHref ? (
            <>
              <span className="text-muted-foreground" aria-hidden>
                ·
              </span>
              <a
                href={pluginsHref}
                onClick={onOpenPlugins}
                className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline focus-ring"
              >
                {block.action === "connect" ? t("tools.card.connect") : t("tools.card.openPlugins")}
                <ArrowUpRight className="h-3 w-3" aria-hidden />
              </a>
            </>
          ) : null}
        </p>
      ) : null}
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            id={panelId}
            initial={reduceMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
            animate={reduceMotion ? { opacity: 1 } : { height: "auto", opacity: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { height: 0, opacity: 0, transition: { duration: 0.14 } }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="overflow-hidden"
          >
            {total === 0 ? (
              <p className="border-t border-border/40 px-4 py-3 text-xs text-muted-foreground">
                {t("tools.card.noTools")}
              </p>
            ) : (
              <ul className="divide-y divide-border/40 border-t border-border/40">
                {list.map((row) => (
                  <li key={row.key} className="flex items-center gap-3 px-4 py-2.5">
                    <div className="min-w-0 flex-1">
                      <code className="block break-all font-mono text-[13px] font-semibold text-foreground">
                        <Highlight text={row.name} query={query} />
                      </code>
                      {row.description || row.lockLabel ? (
                        <p className="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground" title={row.description}>
                          {row.lockLabel ? `${row.lockLabel}${row.description ? " · " : ""}` : null}
                          <Highlight text={row.description} query={query} />
                        </p>
                      ) : null}
                    </div>
                    <ToggleSwitch
                      checked={row.on}
                      disabled={Boolean(block) || row.locked || busy || busyRowKey === row.key}
                      onToggle={() => onSetRows([row.key], !row.on)}
                      label={rowLabel(row)}
                      size="sm"
                    />
                  </li>
                ))}
                {hidden > 0 ? (
                  <li>
                    <button
                      type="button"
                      onClick={() => setShowAll(true)}
                      className="w-full px-4 py-2.5 text-left text-xs font-medium text-primary transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring [@media(pointer:coarse)]:min-h-11"
                    >
                      {t("tools.card.showAll", { count: group.visible.length })}
                    </button>
                  </li>
                ) : null}
              </ul>
            )}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </li>
  );
}

/**
 * The whole-card switch: on when every movable row is, off when none is, and a
 * half-filled track with the knob in the middle when only some are
 * (`aria-checked="mixed"`). Custom because the shared ToggleSwitch has two
 * states only; it copies that switch's `sm` look so the two read as one.
 * Toggling a partial card switches every movable row on.
 */
function GroupSwitch({
  state,
  disabled,
  busy,
  label,
  onToggle,
}: {
  state: GroupSwitchState;
  disabled: boolean;
  /** Saving: held, with the wait cursor (as the row switches show it). */
  busy: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={state === "on" ? true : state === "some" ? "mixed" : false}
      aria-label={label}
      aria-busy={busy || undefined}
      disabled={disabled || busy}
      onClick={onToggle}
      className={cn(
        "relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors focus-ring focus-visible:ring-offset-1 after:absolute after:-inset-3 after:content-['']",
        state === "on" ? "bg-primary" : state === "some" ? "bg-primary/45" : "bg-muted ring-1 ring-inset ring-border",
        disabled && "cursor-not-allowed opacity-50",
        busy && "cursor-wait opacity-70",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "inline-block h-4 w-4 transform rounded-full bg-background shadow transition-transform",
          state === "on" ? "translate-x-4" : state === "some" ? "translate-x-2.5" : "translate-x-0.5",
        )}
      />
    </button>
  );
}

/** The search's match in a tool's name or description, marked. */
function Highlight({ text, query }: { text: string; query: string }): ReactNode {
  const q = query.trim().toLowerCase();
  const at = q ? text.toLowerCase().indexOf(q) : -1;
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-sm bg-primary/20 px-px text-foreground">{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

/** One built-in tool in the folded card: its name and what it does. */
export type BuiltinToolLine = { name: string; description: string };

/**
 * The built-ins, folded into one card: every agent has them, so there is
 * nothing to switch — the Tools tabs (builder and agent page) list them for
 * reference only. Their "ask first" switches live in Approvals.
 */
export function BuiltinsFoldCard({ tools }: { tools: BuiltinToolLine[] }) {
  const { t } = useTranslation("agents");
  const reduceMotion = useReducedMotion();
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-2xl border border-border/60 bg-background/50">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 rounded-2xl px-3.5 py-3 text-left focus-ring"
      >
        <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-[10px] bg-muted text-muted-foreground">
          <Command className="h-4 w-4" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-foreground">
            {tools.length ? t("tools.builtins.title", { count: tools.length }) : t("tools.builtins.titleNoCount")}
          </span>
          <span className="block text-xs leading-snug text-muted-foreground">
            {t("tools.builtins.foldSubtitle")}
          </span>
        </span>
        <ChevronDown
          className={cn("h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
          aria-hidden
        />
      </button>
      <AnimatePresence initial={false}>
        {open && tools.length ? (
          <motion.ul
            initial={reduceMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
            animate={reduceMotion ? { opacity: 1 } : { height: "auto", opacity: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="overflow-hidden px-4"
          >
            {tools.map((tool) => (
              <li key={tool.name} className="flex items-start gap-2.5 border-t border-border/40 py-2">
                <code className="mt-px flex-shrink-0 rounded bg-muted/60 px-1.5 py-px font-mono text-[11px] text-foreground">
                  {tool.name}
                </code>
                <span className="min-w-0 flex-1 text-xs leading-snug text-muted-foreground">{tool.description}</span>
              </li>
            ))}
            <li className="h-2" aria-hidden />
          </motion.ul>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
