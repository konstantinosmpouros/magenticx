import { Check, ChevronRight, Loader2, PenLine } from "lucide-react";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/shared/ui/command";
import type { McpCatalogueEntry } from "@/shared/lib/types";
import { catalogueActionLabel, catalogueOrder } from "@/features/plugins/lib/mcpServers";
import { McpServerTile } from "./McpServerTile";
import { McpWebSearchChip } from "./McpWebSearchChip";

/**
 * Step 1 of "+ New MCP server" (plan 46 §4.4.1): the catalogue as a
 * searchable list (shadcn Command: type to filter, arrows and Enter to pick)
 * and, below it, a custom server of your own. Each entry says in one line
 * what it is and what picking it does next — Add, Connect (OAuth) or Add key.
 * A web search entry (Tavily) carries the "Web search" chip: its results are
 * the ones answers cite.
 */
export function McpCataloguePicker({
  catalogue,
  addingId,
  onPick,
  onCustom,
}: {
  catalogue: McpCatalogueEntry[];
  /** The entry being added, while it is. */
  addingId: string | null;
  onPick: (entry: McpCatalogueEntry) => void;
  onCustom: () => void;
}) {
  return (
    <Command className="rounded-none bg-transparent" label="Add an MCP server">
      <CommandInput placeholder="Search the catalogue" aria-label="Search the catalogue" />
      <CommandList className="max-h-[min(22rem,55dvh)] px-1.5 pb-1.5 scrollbar-muted">
        <CommandEmpty>No catalogue server matches. Add it as a custom server above.</CommandEmpty>
        <CommandGroup forceMount>
          <CommandItem
            value="custom server"
            forceMount
            onSelect={onCustom}
            className="gap-3 rounded-xl px-2.5 py-2"
          >
            <span
              aria-hidden
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-dashed border-border text-muted-foreground"
            >
              <PenLine className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-foreground">Custom server</span>
              <span className="block truncate text-xs text-muted-foreground">
                Any remote MCP server: a name, its https:// URL and a token
              </span>
            </span>
            <ChevronRight className="text-muted-foreground" aria-hidden />
          </CommandItem>
        </CommandGroup>
        <CommandSeparator className="my-1" alwaysRender />
        {catalogue.length ? (
          <CommandGroup heading="Catalogue">
            {catalogueOrder(catalogue).map((entry) => {
              const busy = addingId === entry.id;
              return (
                <CommandItem
                  key={entry.id}
                  value={`${entry.name} ${entry.id}`}
                  keywords={[entry.description, ...entry.toolsHint]}
                  disabled={entry.added || (addingId !== null && !busy)}
                  onSelect={() => onPick(entry)}
                  className="gap-3 rounded-xl px-2.5 py-2"
                >
                  <McpServerTile logo={entry.logo} />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-sm font-medium text-foreground">{entry.name}</span>
                      {entry.webSearch ? <McpWebSearchChip /> : null}
                    </span>
                    {entry.description ? (
                      <span className="block truncate text-xs text-muted-foreground">{entry.description}</span>
                    ) : null}
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground">
                    {busy ? (
                      <Loader2 className="animate-spin" aria-label="Adding" />
                    ) : entry.added ? (
                      <>
                        <Check aria-hidden /> Added
                      </>
                    ) : (
                      <span className="text-primary">{catalogueActionLabel(entry)}</span>
                    )}
                  </span>
                </CommandItem>
              );
            })}
          </CommandGroup>
        ) : null}
      </CommandList>
    </Command>
  );
}

