import { useState, type ReactNode } from "react";
import {
  Activity,
  AudioLines,
  BookOpen,
  Box,
  Briefcase,
  ChartColumn,
  Check,
  Clapperboard,
  Code2,
  Globe,
  Image,
  KeyRound,
  ListFilter,
  LogIn,
  Mail,
  MapPinned,
  PenLine,
  Wallet,
  Workflow,
  X,
  type LucideIcon,
} from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { ToolbarButton } from "@/shared/ui/toolbar-button";
import type { McpCatalogueCategory, McpCatalogueEntry } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import {
  activeFilterCount,
  CATALOGUE_CATEGORIES,
  CATALOGUE_NEEDS,
  catalogueNeed,
  NO_CATALOGUE_FILTER,
  type McpCatalogueFilter,
  type McpCatalogueNeed,
} from "@/features/plugins/lib/mcpServers";

/**
 * The catalogue's filter: the shared toolbar filter button (`ToolbarButton`
 * with `ListFilter`, as on Automations) beside the search, opening a small
 * panel of choices — what a server needs, its kind, and whether to hide the
 * ones already added — and the pills that show the choices while they are on,
 * each removable with one click.
 *
 * The panel is the shared DropdownMenu with checkbox items, not a Popover:
 * it opens inside the "New MCP server" dialog, and the Popover package carries
 * its own copy of Radix's layer stack, which would fight the dialog's over
 * pointer events (see CLAUDE.md, "Menus and dialogs must share one Radix layer
 * stack"). Ticking a choice keeps the panel open and applies at once (the
 * cards behind update); "Show N servers" closes it. Each choice shows how many
 * servers of the whole catalogue it matches.
 */
const NEED_ICON: Record<McpCatalogueNeed["kind"], LucideIcon> = {
  free: Check,
  optional_key: KeyRound,
  required_key: KeyRound,
  sign_in: LogIn,
};

const KIND_ICON: Record<McpCatalogueCategory, LucideIcon> = {
  docs: BookOpen,
  search: Globe,
  dev: Code2,
  data: ChartColumn,
  observability: Activity,
  productivity: Briefcase,
  comms: Mail,
  content: PenLine,
  image: Image,
  video: Clapperboard,
  audio: AudioLines,
  "3d": Box,
  finance: Wallet,
  automation: Workflow,
  maps: MapPinned,
};

const toggle = <T,>(list: T[], value: T): T[] =>
  list.includes(value) ? list.filter((item) => item !== value) : [...list, value];

/**
 * One choice's row. The shared checkbox item draws its tick in a left gutter;
 * here the box itself is drawn (ticked or not, like the mockup), so the
 * gutter's indicator is hidden and the row starts at the box.
 */
const ITEM = "gap-2.5 rounded-lg px-2.5 py-2 text-[13px] [&>span:first-child]:hidden";

/** Keep the panel open when a choice is ticked: several are usually wanted. */
const keepOpen = (event: Event) => event.preventDefault();

export function McpCatalogueFilterMenu({
  catalogue,
  filter,
  onChange,
  shown,
}: {
  catalogue: McpCatalogueEntry[];
  filter: McpCatalogueFilter;
  onChange: (filter: McpCatalogueFilter) => void;
  /** How many servers the search and filter keep now. */
  shown: number;
}) {
  const [open, setOpen] = useState(false);
  const count = activeFilterCount(filter);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        {/* The same filter button as every page's toolbar (Automations): one icon, a dot while on. */}
        <ToolbarButton label={count ? `Filters, ${count} on` : "Filters"} marked={count > 0}>
          <ListFilter className="h-[17px] w-[17px]" aria-hidden />
        </ToolbarButton>
      </DropdownMenuTrigger>
      {/* z-[93]: it opens over the "New MCP server" dialog (z-[92]), like the
          app's other in-dialog pickers; at the menu's default z-50 it sat
          under the dialog's scrim, which took every click. */}
      {/* Fifteen kinds: they sit in two columns, and the panel scrolls when
          the screen is shorter than it (a phone in landscape). */}
      <DropdownMenuContent
        align="end"
        sideOffset={8}
        collisionPadding={12}
        className="z-[93] max-h-[var(--radix-dropdown-menu-content-available-height)] w-[22rem] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-2xl p-1.5"
      >
        <FilterGroup title="What it needs">
          {CATALOGUE_NEEDS.map(({ kind, label }) => (
            <FilterOption
              key={kind}
              icon={NEED_ICON[kind]}
              label={label}
              count={catalogue.filter((entry) => catalogueNeed(entry).kind === kind).length}
              checked={filter.needs.includes(kind)}
              onToggle={() => onChange({ ...filter, needs: toggle(filter.needs, kind) })}
            />
          ))}
        </FilterGroup>
        <DropdownMenuSeparator className="mx-1 my-1.5" />
        <FilterGroup title="Kind">
          <div className="grid grid-cols-2">
            {CATALOGUE_CATEGORIES.map(({ kind, label }) => (
              <FilterOption
                key={kind}
                icon={KIND_ICON[kind]}
                label={label}
                count={catalogue.filter((entry) => entry.category === kind).length}
                checked={filter.kinds.includes(kind)}
                onToggle={() => onChange({ ...filter, kinds: toggle(filter.kinds, kind) })}
              />
            ))}
          </div>
        </FilterGroup>
        <DropdownMenuSeparator className="mx-1 my-1.5" />
        <DropdownMenuCheckboxItem
          checked={filter.hideAdded}
          onCheckedChange={() => onChange({ ...filter, hideAdded: !filter.hideAdded })}
          onSelect={keepOpen}
          className={ITEM}
        >
          <span className="flex-1">Hide added</span>
          {/* A switch's look only: the item itself is the control (menuitemcheckbox). */}
          <span
            aria-hidden
            className={cn(
              "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors",
              filter.hideAdded ? "bg-primary" : "bg-muted ring-1 ring-inset ring-border",
            )}
          >
            <span
              className={cn(
                "inline-block h-4 w-4 rounded-full bg-background shadow transition-transform",
                filter.hideAdded ? "translate-x-4" : "translate-x-0.5",
              )}
            />
          </span>
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator className="mx-1 my-1.5" />
        <div className="flex items-center justify-between gap-2 px-1 pb-0.5">
          <DropdownMenuItem
            disabled={!count}
            onSelect={(event) => {
              keepOpen(event);
              onChange(NO_CATALOGUE_FILTER);
            }}
            className="rounded-lg px-2 py-1.5 text-xs text-muted-foreground"
          >
            Clear all
          </DropdownMenuItem>
          <DropdownMenuItem className="rounded-lg px-2 py-1.5 text-xs font-semibold text-primary focus:text-primary">
            Show {shown} {shown === 1 ? "server" : "servers"}
          </DropdownMenuItem>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FilterGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <DropdownMenuGroup aria-label={title}>
      <DropdownMenuLabel className="px-2.5 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </DropdownMenuLabel>
      {children}
    </DropdownMenuGroup>
  );
}

function FilterOption({
  icon: Icon,
  label,
  count,
  checked,
  onToggle,
}: {
  icon: LucideIcon;
  label: string;
  count: number;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <DropdownMenuCheckboxItem checked={checked} onCheckedChange={onToggle} onSelect={keepOpen} className={ITEM}>
      <span
        aria-hidden
        className={cn(
          "grid size-4 shrink-0 place-items-center rounded-[5px] border transition-colors",
          checked ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background",
        )}
      >
        {checked ? <Check className="h-3 w-3" strokeWidth={3} /> : null}
      </span>
      <Icon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="text-[11px] tabular-nums text-muted-foreground">{count}</span>
    </DropdownMenuCheckboxItem>
  );
}

/** The filter's choices while on, as pills under the search; ✕ turns one off. */
export function McpCatalogueFilterPills({
  filter,
  onChange,
}: {
  filter: McpCatalogueFilter;
  onChange: (filter: McpCatalogueFilter) => void;
}) {
  const pills = [
    ...filter.needs.map((kind) => ({
      key: `need-${kind}`,
      label: CATALOGUE_NEEDS.find((n) => n.kind === kind)?.label ?? kind,
      remove: () => onChange({ ...filter, needs: filter.needs.filter((k) => k !== kind) }),
    })),
    ...filter.kinds.map((kind) => ({
      key: `kind-${kind}`,
      label: CATALOGUE_CATEGORIES.find((c) => c.kind === kind)?.label ?? kind,
      remove: () => onChange({ ...filter, kinds: filter.kinds.filter((k) => k !== kind) }),
    })),
    ...(filter.hideAdded
      ? [{ key: "hide-added", label: "Hide added", remove: () => onChange({ ...filter, hideAdded: false }) }]
      : []),
  ];
  if (!pills.length) return null;
  return (
    <ul className="flex flex-wrap gap-1.5 px-4 pt-2.5 sm:px-5" aria-label="Filters on">
      {pills.map((pill) => (
        <li key={pill.key}>
          <button
            type="button"
            onClick={pill.remove}
            aria-label={`Remove filter: ${pill.label}`}
            className="flex items-center gap-1 rounded-full bg-primary/10 py-1 pl-2.5 pr-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/15 focus-ring"
          >
            {pill.label}
            <X className="h-3 w-3" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}
