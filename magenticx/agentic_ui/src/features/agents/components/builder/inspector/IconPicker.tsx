import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type WheelEvent,
} from "react";
import {
  defaultRangeExtractor,
  observeElementRect,
  useVirtualizer,
  type Range,
} from "@tanstack/react-virtual";
import { ChevronDown, ChevronLeft, ChevronRight, Search, X } from "lucide-react";

import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import { formatNumber } from "@/shared/lib/i18n/format";
import { mapIcon } from "@/shared/lib/consts";
import { toLucideIconName } from "@/shared/lib/lucideIcons";
import { Popover, PopoverTrigger } from "@/shared/ui/popover";
import { PickerContent } from "@/shared/ui/picker-trigger";
import { SelectedIndicator } from "@/shared/ui/selected-indicator";
import { ICON_GROUPS, iconLabel, searchIcons } from "@/features/agents/lib/iconSearch";
import { useIconCatalog } from "@/features/agents/hooks/useIconCatalog";
import { useRecentIcons } from "@/features/agents/hooks/useRecentIcons";

/**
 * The agent's icon: a trigger showing the current one, opening a searchable
 * grid of every Lucide icon (~1,500).
 *
 * Assembled here from the shared picker surface (`PickerContent`, the date and
 * time pickers' popover) and `@tanstack/react-virtual`, because no ready-made
 * icon picker fits: shadcn and AI Elements have none, and the community ones
 * import every icon up front, which is the bundle cost this avoids. Only the
 * catalog's names and words load when it opens (`useIconCatalog`); each icon is
 * fetched as it scrolls into view (`mapIcon` → `shared/lib/lucideIcons`).
 *
 * The grid is an ARIA grid with one tab stop: arrows move by cell and row,
 * Home/End to the row's ends, Ctrl+Home/End to the first and last icon,
 * PageUp/PageDown by a screen; ↓ from the search field enters it and ↑ from the
 * first row returns. Enter in the search field picks the best match.
 */

const GAP = 2;
const VISIBLE_ROWS = 6;
/** Cell size and columns: 40px on a mouse, the 44px touch minimum on a finger. */
const FINE = { cell: 40, cols: 8 };
const COARSE = { cell: 44, cols: 7 };

const coarsePointer = () =>
  typeof window !== "undefined" && (window.matchMedia?.("(pointer: coarse)").matches ?? false);

export function IconPicker({
  id,
  value,
  onChange,
  invalid,
  describedBy,
}: {
  /** The trigger's id, for the field's label and for issues that focus it. */
  id: string;
  /** The stored icon: a kebab-case Lucide name, or an older PascalCase one. */
  value: string;
  onChange: (name: string) => void;
  invalid?: boolean;
  describedBy?: string;
}) {
  const { t } = useTranslation("agents");
  const [open, setOpen] = useState(false);
  const [coarse] = useState(coarsePointer);
  const layout = coarse ? COARSE : FINE;
  const selected = toLucideIconName(value);
  const Current = mapIcon(value);
  const gridWidth = layout.cols * layout.cell + (layout.cols - 1) * GAP;
  // The field's label names the trigger ("Icon"); the icon it shows is added
  // as its description, so a screen reader hears both.
  const valueId = useId();

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          aria-invalid={invalid || undefined}
          aria-describedby={[valueId, describedBy].filter(Boolean).join(" ")}
          className={cn(
            "group flex w-full min-w-0 items-center gap-3 rounded-xl border border-border/70 bg-background/70 py-1.5 pl-1.5 pr-3 text-left text-sm text-foreground transition-[border-color,box-shadow] focus-ring",
            "[@media(hover:hover)]:hover:border-border data-[state=open]:border-primary/50 aria-[invalid=true]:border-destructive/60",
          )}
        >
          <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-primary/[0.12] text-primary">
            <Current className="h-[18px] w-[18px]" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span id={valueId} className="block truncate font-medium">
              {selected ? iconLabel(selected) : t("icons.default")}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {t("icons.chooseAny")}
            </span>
          </span>
          <ChevronDown
            className="h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform duration-150 group-data-[state=open]:rotate-180 motion-reduce:transition-none"
            aria-hidden
          />
        </button>
      </PopoverTrigger>
      <PickerContent
        align="start"
        style={{ width: gridWidth + 18 }}
        className="max-w-[calc(100vw-24px)] overflow-hidden"
        onOpenAutoFocus={(event) => {
          // On a phone, focusing the search field would open the keyboard over
          // the grid before anyone asked to type.
          if (coarse) event.preventDefault();
        }}
      >
        <IconPickerPanel
          layout={layout}
          selected={selected}
          onPick={(name) => {
            onChange(name);
            setOpen(false);
          }}
        />
      </PickerContent>
    </Popover>
  );
}

function IconPickerPanel({
  layout,
  selected,
  onPick,
}: {
  layout: { cell: number; cols: number };
  selected: string | null;
  onPick: (name: string) => void;
}) {
  const { t } = useTranslation("agents");
  const { catalog, failed, retry } = useIconCatalog();
  const { recent, remember } = useRecentIcons();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<string | null>(null);
  const searchId = useId();
  const searchRef = useRef<HTMLInputElement | null>(null);

  const results = useMemo(
    () => (catalog ? searchIcons(catalog, query, group) : []),
    [catalog, query, group],
  );
  const browsing = !query.trim() && !group;
  const groupKey = group ? ICON_GROUPS.find((g) => g.id === group)?.labelKey : undefined;
  const groupLabel = group ? (groupKey ? t(groupKey) : "") : t("icons.allIcons");

  const pick = (name: string) => {
    remember(name);
    onPick(name);
  };

  // A mouse wheel scrolls the chip row sideways: it has no scrollbar to drag.
  const onChipsWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX))
      event.currentTarget.scrollLeft += event.deltaY;
  };

  // Whether the chip row has more to the left / right, for its arrows and fades.
  const chipsRef = useRef<HTMLDivElement | null>(null);
  const [chipsEdge, setChipsEdge] = useState({ left: false, right: false });
  const updateChipsEdge = useCallback(() => {
    const el = chipsRef.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setChipsEdge((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);
  useEffect(() => {
    const el = chipsRef.current;
    if (!el) return;
    updateChipsEdge();
    // No ResizeObserver (old engines, test DOMs): the scroll handler still keeps it right.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateChipsEdge);
    observer.observe(el);
    return () => observer.disconnect();
  }, [updateChipsEdge]);
  const scrollChips = (direction: 1 | -1) => {
    const el = chipsRef.current;
    if (!el) return;
    el.scrollBy({ left: direction * el.clientWidth * 0.7, behavior: "smooth" });
  };

  return (
    <div className="flex flex-col">
      <div className="space-y-2 border-b border-picker-border/60 p-2">
        <div className="flex items-center justify-between px-1 pt-0.5">
          <label htmlFor={searchId} className="text-xs font-semibold text-picker-foreground">
            {t("icons.search")}
          </label>
          {catalog ? (
            <span className="text-[11px] tabular-nums text-picker-muted">
              {t("icons.count", { count: results.length, formatted: formatNumber(results.length) })}
            </span>
          ) : null}
        </div>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-picker-muted"
            aria-hidden
          />
          <input
            ref={searchRef}
            id={searchId}
            type="text"
            inputMode="search"
            autoComplete="off"
            spellCheck={false}
            value={query}
            placeholder={t("icons.placeholder")}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && results.length) {
                event.preventDefault();
                pick(results[0]);
              } else if (event.key === "ArrowDown" && results.length) {
                event.preventDefault();
                document
                  .querySelector<HTMLButtonElement>(`[data-icon-grid="${searchId}"] [tabindex="0"]`)
                  ?.focus();
              }
            }}
            className={cn(
              "h-9 w-full rounded-lg border border-picker-border/70 bg-transparent pl-8 pr-8 text-sm text-picker-foreground placeholder:text-picker-muted/80",
              "focus-visible:border-picker-ring/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-picker-ring/25 [@media(pointer:coarse)]:h-11",
            )}
          />
          {query ? (
            <button
              type="button"
              aria-label={t("icons.clearSearch")}
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
              className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-picker-muted transition-colors focus-ring [@media(hover:hover)]:hover:bg-picker-hover [@media(hover:hover)]:hover:text-picker-foreground [@media(pointer:coarse)]:size-11 [@media(pointer:coarse)]:right-0"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          ) : null}
        </div>
        {/* The chip row scrolls sideways (wheel, drag or the arrows). An arrow
            and a fade show on each side only while there is more that way, so
            it is clear the row continues. */}
        <div className="relative -mx-2">
        {chipsEdge.left ? (
          <ChipScrollButton side="left" onClick={() => scrollChips(-1)} />
        ) : null}
        {chipsEdge.right ? (
          <ChipScrollButton side="right" onClick={() => scrollChips(1)} />
        ) : null}
        <div
          ref={chipsRef}
          role="group"
          aria-label={t("icons.groupsLabel")}
          onWheel={onChipsWheel}
          onScroll={updateChipsEdge}
          className="scrollbar-none flex gap-1 overflow-x-auto px-2"
        >
          {[
            { id: null as string | null, label: t("icons.all") },
            ...ICON_GROUPS.map((g) => ({ id: g.id as string | null, label: t(g.labelKey) })),
          ].map((chip) => {
            const on = chip.id === group;
            return (
              <button
                key={chip.id ?? "all"}
                type="button"
                aria-pressed={on}
                onClick={() => setGroup(chip.id)}
                className={cn(
                  // Same size on a phone; the 44px tap target is an invisible
                  // hit area above and below, so the row stays compact.
                  "relative flex-shrink-0 whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-ring [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:inset-x-0 [@media(pointer:coarse)]:after:-inset-y-2 [@media(pointer:coarse)]:after:content-['']",
                  on
                    ? "border-picker-accent/40 text-picker-accent"
                    : "border-picker-border/70 text-picker-muted [@media(hover:hover)]:hover:bg-picker-hover [@media(hover:hover)]:hover:text-picker-foreground",
                )}
              >
                {on ? (
                  <SelectedIndicator className="absolute inset-0 rounded-full bg-picker-accent/[0.12]" />
                ) : null}
                <span className="relative">{chip.label}</span>
              </button>
            );
          })}
        </div>
        </div>
      </div>

      {browsing && recent.length ? (
        <div className="border-b border-picker-border/60 px-2 pb-2 pt-1.5">
          <p className="px-1 pb-1 text-[11px] font-semibold uppercase tracking-wide text-picker-muted">
            {t("icons.recent")}
          </p>
          <div
            role="group"
            aria-label={t("icons.recentLabel")}
            className="grid justify-items-center"
            style={{ gridTemplateColumns: `repeat(${layout.cols}, minmax(0, 1fr))`, rowGap: GAP }}
          >
            {recent.slice(0, layout.cols).map((name) => (
              <IconCell
                key={name}
                name={name}
                size={layout.cell}
                selected={name === selected}
                tabIndex={0}
                onPick={pick}
              />
            ))}
          </div>
        </div>
      ) : null}

      {catalog ? (
        <IconGrid
          gridId={searchId}
          names={results}
          label={query.trim() ? t("icons.matching", { query: query.trim() }) : groupLabel}
          layout={layout}
          selected={selected}
          onPick={pick}
          onLeaveTop={() => searchRef.current?.focus()}
          empty={
            <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
              <p className="text-sm text-picker-foreground">{t("icons.noMatch", { query: query.trim() })}</p>
              <p className="text-xs text-picker-muted">
                {t("icons.tryBroader")}
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setGroup(null);
                  searchRef.current?.focus();
                }}
                className="mt-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-picker-accent focus-ring [@media(hover:hover)]:hover:bg-picker-hover [@media(pointer:coarse)]:min-h-11"
              >
                {t("icons.showAll")}
              </button>
            </div>
          }
        />
      ) : failed ? (
        <div role="alert" className="flex flex-col items-center gap-2 px-4 py-10 text-center">
          <p className="text-sm text-picker-foreground">{t("icons.loadFailed")}</p>
          <button
            type="button"
            onClick={retry}
            className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-picker-accent focus-ring [@media(hover:hover)]:hover:bg-picker-hover [@media(pointer:coarse)]:min-h-11"
          >
            {t("inspector.tryAgain")}
          </button>
        </div>
      ) : (
        <div
          aria-busy="true"
          aria-label={t("icons.loading")}
          className="grid justify-items-center p-2"
          style={{
            gridTemplateColumns: `repeat(${layout.cols}, minmax(0, 1fr))`,
            gap: GAP,
            height: VISIBLE_ROWS * (layout.cell + GAP) - GAP + 16,
          }}
        >
          {Array.from({ length: layout.cols * VISIBLE_ROWS }, (_, index) => (
            <span
              key={index}
              className="animate-pulse rounded-lg bg-picker-hover motion-reduce:animate-none"
              style={{ width: layout.cell - 8, height: layout.cell - 8, margin: 4 }}
              aria-hidden
            />
          ))}
        </div>
      )}
    </div>
  );
}

function IconCell({
  name,
  size,
  selected,
  tabIndex,
  onPick,
  onKeyDown,
  index,
}: {
  name: string;
  size: number;
  selected: boolean;
  tabIndex: number;
  onPick: (name: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
  index?: number;
}) {
  const Glyph = mapIcon(name);
  return (
    <button
      type="button"
      tabIndex={tabIndex}
      aria-label={iconLabel(name)}
      aria-pressed={index === undefined ? selected : undefined}
      title={iconLabel(name)}
      data-cell={index}
      onClick={() => onPick(name)}
      onKeyDown={onKeyDown}
      style={{ width: size, height: size }}
      className={cn(
        "relative flex items-center justify-center rounded-lg transition-colors focus-ring",
        selected
          ? "text-picker-accent ring-1 ring-inset ring-picker-accent/45"
          : "text-picker-muted [@media(hover:hover)]:hover:bg-picker-hover [@media(hover:hover)]:hover:text-picker-foreground",
      )}
    >
      {selected ? (
        <SelectedIndicator className="absolute inset-0 rounded-lg bg-picker-accent/[0.12]" />
      ) : null}
      <Glyph className="relative h-[18px] w-[18px]" aria-hidden />
    </button>
  );
}

function IconGrid({
  gridId,
  names,
  label,
  layout,
  selected,
  onPick,
  onLeaveTop,
  empty,
}: {
  gridId: string;
  names: string[];
  label: string;
  layout: { cell: number; cols: number };
  selected: string | null;
  onPick: (name: string) => void;
  onLeaveTop: () => void;
  empty: ReactNode;
}) {
  const { cell, cols } = layout;
  const rowSize = cell + GAP;
  const viewport = VISIBLE_ROWS * rowSize - GAP;
  const rowCount = Math.ceil(names.length / cols);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const focusOnRender = useRef(false);

  const selectedIndex = selected ? names.indexOf(selected) : -1;
  const [active, setActive] = useState(() => Math.max(0, selectedIndex));
  // A new search or group starts at its first icon (or the selected one).
  const [shownNames, setShownNames] = useState(names);
  if (shownNames !== names) {
    setShownNames(names);
    setActive(Math.max(0, selectedIndex));
  }
  const activeIndex = Math.min(active, Math.max(0, names.length - 1));
  const activeRow = Math.floor(activeIndex / cols);
  const activeRowRef = useRef(activeRow);
  activeRowRef.current = activeRow;

  // The row holding the tab stop stays rendered when scrolled away, so focus
  // is never dropped to <body> by a scroll.
  const rangeExtractor = useCallback((range: Range) => {
    const rows = defaultRangeExtractor(range);
    const keep = activeRowRef.current;
    return rows.includes(keep) || keep >= range.count
      ? rows
      : [...rows, keep].sort((a, b) => a - b);
  }, []);

  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowSize,
    overscan: 3,
    rangeExtractor,
    // A box with no layout (not yet laid out, or a test DOM) counts as the
    // visible window, so the first rows render instead of none.
    initialRect: { width: 0, height: viewport },
    observeElementRect: (instance, cb) =>
      observeElementRect(instance, (rect) =>
        cb(rect.height > 0 ? rect : { width: rect.width, height: viewport }),
      ),
  });

  // Open on the selected icon, in the middle of the window.
  useEffect(() => {
    if (selectedIndex >= 0)
      virtualizer.scrollToIndex(Math.floor(selectedIndex / cols), { align: "center" });
  }, [names, selectedIndex, cols, virtualizer]);

  useEffect(() => {
    if (!focusOnRender.current) return;
    focusOnRender.current = false;
    scrollRef.current?.querySelector<HTMLButtonElement>(`[data-cell="${activeIndex}"]`)?.focus();
  });

  if (!names.length) return <>{empty}</>;

  const moveTo = (next: number) => {
    const target = Math.max(0, Math.min(names.length - 1, next));
    setActive(target);
    virtualizer.scrollToIndex(Math.floor(target / cols));
    focusOnRender.current = true;
  };

  const onCellKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = activeIndex;
    const rowStart = index - (index % cols);
    const page = VISIBLE_ROWS * cols;
    switch (event.key) {
      case "ArrowRight":
        moveTo(index + 1);
        break;
      case "ArrowLeft":
        moveTo(index - 1);
        break;
      case "ArrowDown":
        if (index + cols < names.length) moveTo(index + cols);
        else if (Math.floor(index / cols) < rowCount - 1) moveTo(names.length - 1);
        break;
      case "ArrowUp":
        if (index - cols >= 0) moveTo(index - cols);
        else onLeaveTop();
        break;
      case "Home":
        moveTo(event.ctrlKey ? 0 : rowStart);
        break;
      case "End":
        moveTo(event.ctrlKey ? names.length - 1 : Math.min(names.length - 1, rowStart + cols - 1));
        break;
      case "PageDown":
        moveTo(index + page);
        break;
      case "PageUp":
        moveTo(index - page);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <div
      ref={scrollRef}
      className="overflow-y-auto overscroll-contain px-2 py-2"
      style={{ height: viewport + 16 }}
    >
      <div
        role="grid"
        aria-label={label}
        aria-rowcount={rowCount}
        aria-colcount={cols}
        data-icon-grid={gridId}
        className="relative w-full"
        style={{ height: virtualizer.getTotalSize() - GAP }}
      >
        {virtualizer.getVirtualItems().map((row) => {
          const start = row.index * cols;
          return (
            <div
              key={row.key}
              role="row"
              aria-rowindex={row.index + 1}
              className="absolute inset-x-0 top-0 grid justify-items-center"
              style={{
                transform: `translateY(${row.start}px)`,
                height: cell,
                gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
              }}
            >
              {names.slice(start, start + cols).map((name, offset) => {
                const index = start + offset;
                return (
                  <div
                    key={name}
                    role="gridcell"
                    aria-colindex={offset + 1}
                    aria-selected={name === selected}
                  >
                    <IconCell
                      name={name}
                      index={index}
                      size={cell}
                      selected={name === selected}
                      tabIndex={index === activeIndex ? 0 : -1}
                      onPick={onPick}
                      onKeyDown={onCellKeyDown}
                    />
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * An arrow at one end of the group chips, shown only while the row has more
 * that way: a small round button over a fade into the picker's surface, so the
 * row visibly continues and a mouse user can page through it without a
 * horizontal wheel. Out of the tab order — the chips themselves are reachable
 * by Tab, and focusing one scrolls it into view.
 */
function ChipScrollButton({ side, onClick }: { side: "left" | "right"; onClick: () => void }) {
  const { t } = useTranslation("agents");
  const Icon = side === "left" ? ChevronLeft : ChevronRight;
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-y-0 z-10 flex w-12 items-center",
        side === "left"
          ? "left-0 justify-start bg-gradient-to-r from-picker from-40% to-transparent pl-1"
          : "right-0 justify-end bg-gradient-to-l from-picker from-40% to-transparent pr-1",
      )}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={side === "left" ? t("icons.earlierGroups") : t("icons.moreGroups")}
        onClick={onClick}
        className="pointer-events-auto relative grid h-6 w-6 place-items-center rounded-full border border-picker-border/70 bg-picker text-picker-muted shadow-sm transition-colors hover:bg-picker-hover hover:text-picker-foreground [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-2.5 [@media(pointer:coarse)]:after:content-['']"
      >
        <Icon className="h-3.5 w-3.5" aria-hidden />
      </button>
    </div>
  );
}
