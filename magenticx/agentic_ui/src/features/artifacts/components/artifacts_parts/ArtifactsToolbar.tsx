/**
 * The Artifacts page's search and filters — one bar pinned to the top of the
 * page while the files scroll under it.
 *
 * - Search: "/" focuses it from anywhere on the page (the hint shows on a
 *   pointer device); Escape clears it, then leaves it.
 * - From `md` up: the origin as a segmented control (All / Attached / Made by
 *   agent) and a Type menu.
 * - Below `md`: a Filter button instead, with a count of the filters in use,
 *   that opens the bottom sheet (ArtifactsFilterSheet).
 */
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronDown, Search, SlidersHorizontal, X } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { ArtifactsFilterSheet } from "@/features/artifacts/components/artifacts_parts/ArtifactsFilterSheet";
import { SegmentedToggle } from "@/features/artifacts/components/artifacts_parts/SegmentedToggle";
import {
  KIND_FILTERS,
  TYPE_FILTERS,
  type KindFilter,
  type TypeFilter,
} from "@/features/artifacts/lib/fileFilters";

/** Typing in a field (or an editor) keeps "/" for itself. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

const CONTROL =
  "h-10 rounded-xl border border-border bg-background text-foreground transition-[background-color,border-color] duration-150 [@media(pointer:coarse)]:h-11";

export function ArtifactsToolbar({
  query,
  onQueryChange,
  kind,
  onKindChange,
  type,
  onTypeChange,
  onResetFilters,
  resultLabel,
}: {
  query: string;
  onQueryChange: (query: string) => void;
  kind: KindFilter;
  onKindChange: (kind: KindFilter) => void;
  type: TypeFilter;
  onTypeChange: (type: TypeFilter) => void;
  /** Origin and type back to All (the search stays). */
  onResetFilters: () => void;
  /** The phone sheet's "Show N files". */
  resultLabel: string;
}) {
  const reduceMotion = useReducedMotion();
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const activeFilters = (kind !== "all" ? 1 : 0) + (type !== "all" ? 1 : 0);
  const typeLabel = type === "all" ? "Type" : TYPE_FILTERS.find((option) => option.id === type)?.label ?? "Type";

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="flex items-center gap-2 md:flex-wrap md:gap-2.5">
      <div className="group/search relative min-w-0 flex-1 md:min-w-[14rem]">
        <Search
          size={16}
          aria-hidden
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors group-focus-within/search:text-primary"
        />
        <label htmlFor="artifacts-search" className="sr-only">
          Search files
        </label>
        <input
          ref={searchRef}
          id="artifacts-search"
          type="search"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            // Clear first, leave second — and never let Escape reach the
            // page's own handlers (closing a panel) while it has work here.
            e.stopPropagation();
            if (query) onQueryChange("");
            else e.currentTarget.blur();
          }}
          placeholder="Search files"
          maxLength={200}
          className={cn(
            CONTROL,
            "w-full pl-9 pr-11 text-[15px] placeholder:text-muted-foreground focus-visible:border-primary/55 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary/15 md:text-sm [&::-webkit-search-cancel-button]:hidden",
          )}
        />
        {query ? (
          <button
            type="button"
            onClick={() => {
              onQueryChange("");
              searchRef.current?.focus();
            }}
            aria-label="Clear search"
            className="absolute right-1 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring after:absolute after:-inset-1.5 after:content-['']"
          >
            <X size={14} aria-hidden />
          </button>
        ) : (
          <kbd
            aria-hidden
            className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded-[5px] border border-border px-1.5 py-px font-mono text-[11px] text-muted-foreground [@media(hover:hover)]:inline-block"
          >
            /
          </kbd>
        )}
      </div>

      <SegmentedToggle
        ariaLabel="Origin"
        options={KIND_FILTERS}
        value={kind}
        onChange={onKindChange}
        className="max-md:hidden"
      />

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={cn(
            CONTROL,
            "group/type inline-flex flex-shrink-0 items-center gap-1.5 px-3.5 text-[13.5px] font-medium hover:bg-[hsl(var(--hover-surface))] focus-ring data-[state=open]:bg-[hsl(var(--hover-surface))] max-md:hidden",
          )}
          >
            {typeLabel}
            <ChevronDown
              size={14}
              aria-hidden
              className="text-muted-foreground transition-transform duration-200 group-data-[state=open]/type:rotate-180 motion-reduce:transition-none"
            />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[12rem]">
          <DropdownMenuRadioGroup value={type} onValueChange={(value) => onTypeChange(value as TypeFilter)}>
            {TYPE_FILTERS.map((option) => (
              <DropdownMenuRadioItem
                key={option.id}
                value={option.id}
                className="py-2 [@media(pointer:coarse)]:min-h-11"
              >
                {option.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <button
        type="button"
        onClick={() => setSheetOpen(true)}
        aria-label={activeFilters ? `Filter, ${activeFilters} active` : "Filter"}
        className={cn(
            CONTROL,
            "relative inline-flex h-11 flex-shrink-0 items-center gap-1.5 px-3.5 text-sm font-medium active:bg-[hsl(var(--hover-surface))] focus-ring md:hidden",
          )}
      >
        <SlidersHorizontal size={16} aria-hidden />
        Filter
        <AnimatePresence>
          {activeFilters ? (
            <motion.span
              key="count"
              aria-hidden
              initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.6 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.6, transition: { duration: 0.12 } }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="absolute -right-1.5 -top-1.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-primary px-1 text-[11px] font-semibold text-primary-foreground"
            >
              {activeFilters}
            </motion.span>
          ) : null}
        </AnimatePresence>
      </button>

      <ArtifactsFilterSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        kind={kind}
        onKindChange={onKindChange}
        type={type}
        onTypeChange={onTypeChange}
        onReset={onResetFilters}
        resultLabel={resultLabel}
      />
    </div>
  );
}
