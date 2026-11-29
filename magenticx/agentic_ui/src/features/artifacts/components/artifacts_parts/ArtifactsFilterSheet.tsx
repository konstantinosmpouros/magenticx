/**
 * The Artifacts page's filters on a phone: a bottom sheet (the shared Radix
 * `Sheet`) with the origin and type as pills, Reset, and "Show N files".
 *
 * A pick applies at once — the files behind the sheet already follow it, so
 * the count on the primary button is the real one (with "+" while more pages
 * remain on the bridge); "Show" only closes the sheet.
 */
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { SelectedIndicator } from "@/shared/ui/selected-indicator";
import { Sheet, SheetContent, SheetTitle } from "@/shared/ui/sheet";
import {
  KIND_FILTERS,
  TYPE_FILTERS,
  type KindFilter,
  type TypeFilter,
} from "@/features/artifacts/lib/fileFilters";

function Pills<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <div role="group" aria-labelledby={`artifacts-filter-${label}`}>
      <p id={`artifacts-filter-${label}`} className="mb-2 text-[13px] text-muted-foreground">
        {label}
      </p>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => {
          const active = value === option.id;
          return (
            <button
              key={option.id}
              type="button"
              onClick={() => onChange(option.id)}
              aria-pressed={active}
              className={cn(
                "relative inline-flex h-11 items-center rounded-full border px-4 text-sm transition-[border-color,color,transform] duration-150 active:scale-[0.97] focus-ring",
                active
                  ? "border-primary/50 font-semibold text-primary"
                  : "border-border text-foreground hover:bg-[hsl(var(--hover-surface))]",
              )}
            >
              {active ? <SelectedIndicator className="absolute inset-0 rounded-full bg-primary/10" /> : null}
              <span className="relative">{option.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ArtifactsFilterSheet({
  open,
  onOpenChange,
  kind,
  onKindChange,
  type,
  onTypeChange,
  onReset,
  resultLabel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: KindFilter;
  onKindChange: (kind: KindFilter) => void;
  type: TypeFilter;
  onTypeChange: (type: TypeFilter) => void;
  onReset: () => void;
  /** "Show 12 files", "Show 30+ files" — the primary button's label. */
  resultLabel: string;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        hideClose
        aria-describedby={undefined}
        className="rounded-t-[1.4rem] border-border px-4 pb-[max(1.375rem,env(safe-area-inset-bottom))] pt-2"
      >
        <div aria-hidden className="mx-auto mb-3 mt-1 h-1 w-9 rounded-full bg-border" />
        <SheetTitle className="mb-4 text-base">Filter</SheetTitle>
        <div className="space-y-5">
          <Pills label="Origin" options={KIND_FILTERS} value={kind} onChange={onKindChange} />
          <Pills label="Type" options={TYPE_FILTERS} value={type} onChange={onTypeChange} />
        </div>
        <div className="mt-6 flex gap-2.5">
          <Button
            type="button"
            variant="outline"
            onClick={onReset}
            className="h-12 flex-1 rounded-full border-border text-[15px] font-semibold"
          >
            Reset
          </Button>
          <Button
            type="button"
            onClick={() => onOpenChange(false)}
            className="h-12 flex-[2] rounded-full text-[15px] font-semibold"
          >
            {resultLabel}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
