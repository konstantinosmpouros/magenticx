import * as React from "react";
import { GripVertical, Loader2, RotateCcw, Search, SearchX, X } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { DockedPanel, PanelHeader } from "@/shared/ui/panel";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import type { WorkflowNodeKindInfo } from "@/shared/lib/types";
import { kindBlurb } from "@/shared/lib/workflowKinds";
import { SMALL_BUTTON } from "@/features/workflows/lib/builder/consts";
import { paletteGroups, suggestedKinds } from "@/features/workflows/lib/builder/palette";
import { KindTile } from "../../workflow_parts/KindTile";
import { useTranslation } from "react-i18next";

type Row = { key: string; entry: WorkflowNodeKindInfo; section?: string };

/**
 * One step kind: click (or Enter) adds it; dragged (a mouse, or a finger
 * after a long press) it goes where it is let go — onto the canvas, or onto a
 * connection to insert it there. A kind the server cannot run now stays
 * listed but disabled, its tooltip says why.
 */
function PickerItem({
  entry,
  active,
  compact,
  onHover,
  onPick,
  onPointerDown,
}: {
  entry: WorkflowNodeKindInfo;
  active: boolean;
  compact: boolean;
  onHover: () => void;
  onPick: () => void;
  onPointerDown: (event: React.PointerEvent) => void;
}) {
  const { t } = useTranslation(["workflows", "common"]);
  const unavailable = entry.available === false;
  const button = (
    <button
      type="button"
      aria-label={unavailable ? t("picker.addUnavailable", { name: entry.label }) : t("picker.add", { name: entry.label })}
      aria-disabled={unavailable || undefined}
      data-active={active ? "true" : undefined}
      data-kind={entry.kind}
      onClick={() => {
        if (!unavailable) onPick();
      }}
      onPointerDown={unavailable ? undefined : onPointerDown}
      onMouseEnter={onHover}
      onFocus={onHover}
      // A drag never selects the row's text or drags it as a link.
      onDragStart={(event) => event.preventDefault()}
      className={cn(
        "group/item flex w-full select-none items-center gap-3 rounded-md px-2.5 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40 [@media(pointer:coarse)]:min-h-12",
        active ? "bg-[hsl(var(--hover-surface))]" : "hover:bg-[hsl(var(--hover-surface))]",
        unavailable ? "cursor-not-allowed opacity-50" : "cursor-grab active:cursor-grabbing",
      )}
    >
      <KindTile kind={entry.kind} size="md" className="h-8 w-8 rounded-lg" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-medium text-foreground">{entry.label}</span>
        <span className="block truncate text-[12px] text-muted-foreground">
          {unavailable ? t("picker.unavailable") : kindBlurb(entry.kind, entry.description)}
        </span>
      </span>
      {compact || unavailable ? null : (
        <GripVertical
          className="h-4 w-4 flex-shrink-0 text-muted-foreground/0 transition-colors group-hover/item:text-muted-foreground/70"
          aria-hidden
        />
      )}
    </button>
  );
  if (!unavailable) return button;
  return (
    <Tooltip delayDuration={400}>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="left" className="max-w-[16rem] text-xs">
        {entry.unavailableReason ?? t("ws.unavailableBody")}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Add a step (plan 50 §3.2): a docked panel over the canvas's right edge (a
 * full-height sheet on a phone), so the graph and the "+" it was opened from
 * stay in sight. A search on top; under it, steps that usually follow the
 * origin step ("Suggested"), then every kind of the catalogue by group.
 * ↑ ↓ move, Enter adds, Esc clears the search or closes. Click adds where the
 * picker was opened for (after the origin step, on an edge, at a dropped
 * handle); drag places it where it is let go. Replaces plan 38's palette.
 */
export function StepPicker({
  open,
  compact,
  catalog,
  isLoading,
  error,
  onRetry,
  origin,
  hidden = false,
  onPick,
  onItemPointerDown,
  onClose,
}: {
  open: boolean;
  compact: boolean;
  catalog: readonly WorkflowNodeKindInfo[];
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  /** The step the new one follows (its "+" or handle): the subtitle and the suggestions. */
  origin: { label: string; kind: string } | null;
  /** A step is being carried out of it (touch): it steps aside, still mounted. */
  hidden?: boolean;
  onPick: (kind: string) => void;
  onItemPointerDown: (kind: string, event: React.PointerEvent) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(["workflows", "common"]);
  const [query, setQuery] = React.useState("");
  const [active, setActive] = React.useState(0);
  const input = React.useRef<HTMLInputElement>(null);
  const list = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    const timer = window.setTimeout(() => input.current?.focus({ preventScroll: true }), 60);
    return () => window.clearTimeout(timer);
  }, [open]);

  const rows = React.useMemo<Row[]>(() => {
    const out: Row[] = [];
    const searching = query.trim().length > 0;
    if (!searching && origin) {
      suggestedKinds(catalog, origin.kind).forEach((entry, index) =>
        out.push({ key: `suggested-${entry.kind}`, entry, section: index === 0 ? t("picker.suggested") : undefined }),
      );
    }
    for (const group of paletteGroups(catalog, query)) {
      group.items.forEach((entry, index) =>
        out.push({ key: entry.kind, entry, section: index === 0 ? group.label : undefined }),
      );
    }
    return out;
  }, [catalog, query, origin, t]);

  React.useEffect(() => {
    list.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  const pick = (entry: WorkflowNodeKindInfo) => {
    if (entry.available !== false) onPick(entry.kind);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(rows.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === "Enter" && event.target === input.current) {
      event.preventDefault();
      const row = rows[active];
      if (row) pick(row.entry);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (query) setQuery("");
      else onClose();
    }
  };

  return (
    <DockedPanel
      open={open}
      compact={compact}
      onClose={onClose}
      label={t("ws.addStepTip")}
      // A step carried out of it (touch): the panel steps aside, still mounted, so the canvas shows and takes the drop
      // (visibility, not opacity: the panel's motion owns its opacity).
      className={hidden ? "invisible" : undefined}
    >
      <div
        className="flex h-full min-h-0 flex-col"
        onKeyDown={onKeyDown}
        data-testid="workflow-step-picker"
      >
        <PanelHeader
          title={t("ws.addStepTip")}
          subtitle={origin ? t("picker.after", { name: origin.label }) : t("picker.newStep")}
          onClose={onClose}
          closeLabel={t("picker.close")}
        >
          <label className="flex h-9 items-center gap-2 rounded-xl border border-border/70 bg-background/70 px-3 transition-[border-color,box-shadow] focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/25">
            <Search className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden />
            <input
              ref={input}
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              placeholder={t("picker.searchPlaceholder")}
              aria-label={t("picker.search")}
              className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
            />
            {query ? (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  input.current?.focus();
                }}
                className="relative rounded text-muted-foreground hover:text-foreground focus-ring after:absolute after:-inset-2.5 after:content-['']"
                aria-label={t("picker.clearSearch")}
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            ) : null}
          </label>
        </PanelHeader>

        <div
          ref={list}
          className="scrollbar-muted relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-3 pb-3 [scrollbar-gutter:stable]"
          role="list"
          aria-label={t("picker.steps")}
        >
          {isLoading ? (
            <div className="flex items-center gap-2 px-2.5 py-4 text-xs text-muted-foreground" aria-busy="true">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              {t("picker.loading")}
            </div>
          ) : error ? (
            <div className="m-1.5 space-y-2 rounded-xl border border-destructive/25 bg-destructive/[0.05] px-3 py-3">
              <p className="text-xs leading-relaxed text-destructive">{error}</p>
              <button type="button" className={SMALL_BUTTON} onClick={onRetry}>
                <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                {t("common:actions.retry")}
              </button>
            </div>
          ) : rows.length ? (
            rows.map((row, index) => (
              <div key={row.key} role="listitem">
                {row.section ? (
                  <h3 className="px-2.5 pb-1.5 pt-4 text-[13px] font-semibold text-foreground">{row.section}</h3>
                ) : null}
                <PickerItem
                  entry={row.entry}
                  active={index === active}
                  compact={compact}
                  onHover={() => setActive(index)}
                  onPick={() => pick(row.entry)}
                  onPointerDown={(event) => onItemPointerDown(row.entry.kind, event)}
                />
              </div>
            ))
          ) : (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
              <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-muted/60 text-muted-foreground">
                <SearchX className="h-4 w-4" aria-hidden />
              </span>
              <p className="text-[13px] text-muted-foreground">
                {query.trim() ? t("picker.noMatch", { query: query.trim() }) : t("picker.none")}
              </p>
              {query.trim() ? (
                <button type="button" className={SMALL_BUTTON} onClick={() => setQuery("")}>
                  {t("picker.clearSearch")}
                </button>
              ) : null}
            </div>
          )}
        </div>

        <footer className="flex flex-shrink-0 items-center gap-3 border-t border-border/50 px-5 py-2.5 text-[11px] text-muted-foreground max-md:hidden">
          <span className="flex items-center gap-1">
            <kbd className="rounded border border-border/70 bg-muted/50 px-1 font-sans">↑</kbd>
            <kbd className="rounded border border-border/70 bg-muted/50 px-1 font-sans">↓</kbd> {t("picker.keyMove")}
          </span>
          <span className="flex items-center gap-1">
            <kbd className="rounded border border-border/70 bg-muted/50 px-1 font-sans">↵</kbd> {t("picker.keyAdd")}
          </span>
          <span className="flex items-center gap-1">{t("picker.keyDrag")}</span>
          <span className="ml-auto flex items-center gap-1">
            {/* eslint-disable-next-line no-restricted-syntax -- a key name */}
            <kbd className="rounded border border-border/70 bg-muted/50 px-1 font-sans">esc</kbd> {t("picker.keyClose")}
          </span>
        </footer>
      </div>
    </DockedPanel>
  );
}
