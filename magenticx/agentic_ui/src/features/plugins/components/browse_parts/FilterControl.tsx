import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ListFilter } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/shared/ui/sheet";
import type { PluginsFilter } from "@/shared/lib/types";
import { NEED_OPTIONS, NO_FILTER, filterCount, type FilterCounts } from "@/features/plugins/lib/browse";
import { SHOW_OPTIONS } from "@/features/plugins/lib/showStorage";

/** A dense menu row, with the check in a left gutter and a count on the right. */
const ROW = "min-h-9 gap-2.5 rounded-lg px-2 text-[13px] [@media(pointer:coarse)]:min-h-11";
const LABEL = "px-2 pb-1 pt-1.5 text-[11px] font-medium text-muted-foreground";

type Props = {
  filter: PluginsFilter;
  onChange: (filter: PluginsFilter) => void;
  /** The count each row would show, where it is known. */
  counts: FilterCounts;
  /** Whether adding asks for different things on this tab; every connector asks for a sign-in. */
  needs: boolean;
  /** Phone layout: the same rows in a bottom sheet. */
  compact: boolean;
};

/**
 * The Plugins header's Filter (plan 51, Linear style): an icon button (a dot
 * on it while a choice is on) opens one flat panel — "Show" over all,
 * installed and not installed, then "Needs" over its four choices, a check on
 * the one picked in each and the count each would show. A choice applies at
 * once; what is on shows as tokens under the kind tabs (`FilterTokens`), and
 * Show stays on across the kinds and between visits. On a phone the same rows
 * open as a bottom sheet.
 */
export function FilterControl({ filter, onChange, counts, needs, compact }: Props) {
  const { t } = useTranslation("plugins");
  const [open, setOpen] = useState(false);
  const count = filterCount(filter);
  const trigger = (
    <button
      type="button"
      aria-label={count ? t("filter.labelOn", { count }) : t("filter.label")}
      onClick={compact ? () => setOpen(true) : undefined}
      title={t("filter.label")}
      className="relative grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring data-[state=open]:bg-[hsl(var(--hover-surface))] data-[state=open]:text-foreground [@media(pointer:coarse)]:size-11"
    >
      <ListFilter className="h-[18px] w-[18px]" aria-hidden />
      {count ? <span aria-hidden className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-primary" /> : null}
    </button>
  );

  if (compact) {
    return (
      <>
        {trigger}
        <FilterSheet open={open} onOpenChange={setOpen} filter={filter} onChange={onChange} counts={counts} needs={needs} />
      </>
    );
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="w-56 rounded-xl p-1">
        <DropdownMenuGroup aria-label={t("filter.show")}>
          <DropdownMenuLabel className={LABEL}>{t("filter.show")}</DropdownMenuLabel>
          {SHOW_OPTIONS.map((show) => (
            <MenuRow
              key={show}
              checked={filter.show === show}
              label={t(`shows.${show}`)}
              count={counts.show(show)}
              onSelect={() => onChange({ ...filter, show })}
            />
          ))}
        </DropdownMenuGroup>
        {needs ? (
          <>
            <DropdownMenuSeparator className="mx-1" />
            <DropdownMenuGroup aria-label={t("filter.needs")}>
              <DropdownMenuLabel className={LABEL}>{t("filter.needs")}</DropdownMenuLabel>
              {NEED_OPTIONS.map((option) => (
                <MenuRow
                  key={option.id}
                  checked={filter.need === option.id}
                  label={t(`needs.${option.id}.label`)}
                  count={counts.need(option.id)}
                  onSelect={() => onChange({ ...filter, need: option.id })}
                />
              ))}
            </DropdownMenuGroup>
          </>
        ) : null}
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
  count?: number;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem role="menuitemradio" aria-checked={checked} onSelect={onSelect} className={ROW}>
      <span className="grid w-4 shrink-0 place-items-center">
        {checked ? <Check className="h-3.5 w-3.5" aria-hidden /> : null}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined ? <span className="text-[11px] tabular-nums text-muted-foreground">{count}</span> : null}
    </DropdownMenuItem>
  );
}

function SheetRow({
  checked,
  label,
  count,
  onPick,
}: {
  checked: boolean;
  label: string;
  count?: number;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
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
  needs,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filter: PluginsFilter;
  onChange: (filter: PluginsFilter) => void;
  counts: FilterCounts;
  needs: boolean;
}) {
  const { t } = useTranslation("plugins");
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
          <SheetTitle className="text-[15px] font-semibold">{t("filter.label")}</SheetTitle>
          {filterCount(filter) ? (
            <button
              type="button"
              onClick={() => onChange(NO_FILTER)}
              className="relative rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground focus-ring after:absolute after:-inset-2 after:content-['']"
            >
              {t("filter.clear")}
            </button>
          ) : null}
        </div>
        <div role="menu" aria-label={t("filter.show")}>
          <p className={LABEL}>{t("filter.show")}</p>
          {SHOW_OPTIONS.map((show) => (
            <SheetRow
              key={show}
              checked={filter.show === show}
              label={t(`shows.${show}`)}
              count={counts.show(show)}
              onPick={() => onChange({ ...filter, show })}
            />
          ))}
        </div>
        {needs ? (
          <div role="menu" aria-label={t("filter.needs")} className="mt-1 border-t border-border/50 pt-1.5">
            <p className={LABEL}>{t("filter.needs")}</p>
            {NEED_OPTIONS.map((option) => (
              <SheetRow
                key={option.id}
                checked={filter.need === option.id}
                label={t(`needs.${option.id}.label`)}
                count={counts.need(option.id)}
                onPick={() => onChange({ ...filter, need: option.id })}
              />
            ))}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
