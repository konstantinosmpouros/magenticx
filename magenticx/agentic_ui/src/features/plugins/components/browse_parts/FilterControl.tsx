import { useState, type ReactNode } from "react";
import { Check, ListFilter } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/shared/ui/sheet";
import { cn } from "@/shared/lib/utils";
import type { PluginsFilter } from "@/shared/lib/types";
import { KIND_OPTIONS, NEED_OPTIONS, filterCount, type FilterCounts } from "@/features/plugins/lib/browse";

/** A dense menu row, with the check in a left gutter and a count on the right. */
const ROW = "min-h-9 gap-2.5 rounded-lg px-2 text-[13px] [@media(pointer:coarse)]:min-h-11";
const LABEL = "px-2 pb-1 pt-1.5 text-[11px] font-medium text-muted-foreground";

type Props = {
  filter: PluginsFilter;
  onChange: (filter: PluginsFilter) => void;
  counts: FilterCounts;
  /** Phone layout: the same rows in a bottom sheet. */
  compact: boolean;
};

/**
 * Browse's Filter (plan 51, Linear style): a "Filter" button opens Type › and
 * Needs › submenus (a check on the choice, the count each would show) and
 * Hide added. Every choice applies at once; what is on shows as tokens under
 * the search (`FilterTokens`). On a phone the same rows open as a bottom sheet.
 */
export function FilterControl({ filter, onChange, counts, compact }: Props) {
  const [open, setOpen] = useState(false);
  const count = filterCount(filter);
  const trigger = (
    <button
      type="button"
      aria-label={count ? `Filter, ${count} on` : "Filter"}
      onClick={compact ? () => setOpen(true) : undefined}
      className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring data-[state=open]:bg-[hsl(var(--hover-surface))] data-[state=open]:text-foreground [@media(pointer:coarse)]:min-h-11"
    >
      <ListFilter className="h-4 w-4" aria-hidden />
      <span className="max-sm:sr-only">Filter</span>
    </button>
  );

  if (compact) {
    return (
      <>
        {trigger}
        <FilterSheet open={open} onOpenChange={setOpen} filter={filter} onChange={onChange} counts={counts} />
      </>
    );
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="w-52 rounded-xl p-1">
        <SubMenu label="Type" value={KIND_OPTIONS.find((option) => option.id === filter.kind)?.short ?? ""}>
          {KIND_OPTIONS.map((option) => (
            <MenuRow
              key={option.id}
              checked={filter.kind === option.id}
              label={option.label}
              count={counts.kind(option.id)}
              onSelect={() => onChange({ ...filter, kind: option.id })}
            />
          ))}
        </SubMenu>
        <SubMenu label="Needs" value={NEED_OPTIONS.find((option) => option.id === filter.need)?.short ?? ""}>
          {NEED_OPTIONS.map((option) => (
            <MenuRow
              key={option.id}
              checked={filter.need === option.id}
              label={option.label}
              count={counts.need(option.id)}
              onSelect={() => onChange({ ...filter, need: option.id })}
            />
          ))}
        </SubMenu>
        <DropdownMenuSeparator className="mx-1" />
        <DropdownMenuItem
          role="menuitemcheckbox"
          aria-checked={filter.hideAdded}
          // The menu stays open: hiding added items is a toggle, not a pick.
          onSelect={(event) => {
            event.preventDefault();
            onChange({ ...filter, hideAdded: !filter.hideAdded });
          }}
          className={ROW}
        >
          <span className="grid w-4 shrink-0 place-items-center">
            {filter.hideAdded ? <Check className="h-3.5 w-3.5" aria-hidden /> : null}
          </span>
          <span className="flex-1">Hide added</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MenuRow({
  checked,
  label,
  count,
  onSelect,
}: {
  checked: boolean;
  label: string;
  count: number;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem role="menuitemradio" aria-checked={checked} onSelect={onSelect} className={ROW}>
      <span className="grid w-4 shrink-0 place-items-center">
        {checked ? <Check className="h-3.5 w-3.5" aria-hidden /> : null}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="text-[11px] tabular-nums text-muted-foreground">{count}</span>
    </DropdownMenuItem>
  );
}

function SubMenu({ label, value, children }: { label: string; value: string; children: ReactNode }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className={cn(ROW, "pl-2")}>
        <span className="flex-1">{label}</span>
        <span className="text-xs text-muted-foreground">{value}</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent sideOffset={6} className="w-56 rounded-xl p-1">
        {children}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function SheetRow({
  checked,
  label,
  count,
  onPick,
  role,
}: {
  checked: boolean;
  label: string;
  count?: number;
  onPick: () => void;
  role: "menuitemradio" | "menuitemcheckbox";
}) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={checked}
      onClick={onPick}
      className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2 text-left text-[14px] text-foreground transition-colors focus-ring active:bg-[hsl(var(--hover-surface))]"
    >
      <span className="grid w-4 shrink-0 place-items-center text-primary">
        {checked ? <Check className="h-4 w-4" aria-hidden /> : null}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined ? <span className="text-xs tabular-nums text-muted-foreground">{count}</span> : null}
    </button>
  );
}

function FilterSheet({
  open,
  onOpenChange,
  filter,
  onChange,
  counts,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filter: PluginsFilter;
  onChange: (filter: PluginsFilter) => void;
  counts: FilterCounts;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        hideClose
        // No focus ring on the first row when the sheet opens by touch.
        onOpenAutoFocus={(event) => event.preventDefault()}
        className="max-h-[85dvh] overflow-y-auto rounded-t-[1.4rem] border-border/60 bg-popover px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2"
      >
        <div aria-hidden className="mx-auto mb-1.5 h-1 w-9 rounded-full bg-muted-foreground/30" />
        <div className="flex items-center justify-between px-2 pb-1">
          <SheetTitle className="text-[15px] font-semibold">Filter</SheetTitle>
          {filterCount(filter) ? (
            <button
              type="button"
              onClick={() => onChange({ ...filter, kind: "all", need: "any", hideAdded: false })}
              className="relative rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground focus-ring after:absolute after:-inset-2 after:content-['']"
            >
              Clear
            </button>
          ) : null}
        </div>
        <div role="menu" aria-label="Type">
          <p className={LABEL}>Type</p>
          {KIND_OPTIONS.map((option) => (
            <SheetRow
              key={option.id}
              role="menuitemradio"
              checked={filter.kind === option.id}
              label={option.label}
              count={counts.kind(option.id)}
              onPick={() => onChange({ ...filter, kind: option.id })}
            />
          ))}
        </div>
        <div role="menu" aria-label="Needs" className="mt-1 border-t border-border/50 pt-1">
          <p className={LABEL}>Needs</p>
          {NEED_OPTIONS.map((option) => (
            <SheetRow
              key={option.id}
              role="menuitemradio"
              checked={filter.need === option.id}
              label={option.label}
              count={counts.need(option.id)}
              onPick={() => onChange({ ...filter, need: option.id })}
            />
          ))}
        </div>
        <div role="menu" aria-label="Added" className="mt-1 border-t border-border/50 pt-1">
          <SheetRow
            role="menuitemcheckbox"
            checked={filter.hideAdded}
            label="Hide added"
            onPick={() => onChange({ ...filter, hideAdded: !filter.hideAdded })}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
