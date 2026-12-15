import * as React from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { Command as CommandPrimitive } from "cmdk";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import { INTERACTIVE_SURFACE } from "@/shared/lib/consts";
import { EFFORT_LABELS, EFFORT_SHORT_LABELS } from "@/shared/lib/consts";
import type { Agent, EffortLevel } from "@/shared/lib/types";
import { AgentsIcon } from "@/shared/ui/agents-icon";
import { Command, CommandInput, CommandItem, CommandSeparator } from "@/shared/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { AgentSearchDialog } from "@/features/chat/components/AgentSearchDialog";
import { EffortScale } from "@/features/chat/components/EffortScale";
import {
  PICKER_LIMIT,
  pickerDefaults,
  readRecentAgentIds,
  rememberAgentPick,
  searchPickerAgents,
} from "@/features/chat/lib/agentPicker";

const ROW = cn(
  "flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm",
  "data-[selected=true]:bg-muted data-[selected=true]:text-foreground",
);

/**
 * The chat's agent picker: a search box over at most five rows, so it never
 * grows or scrolls however many agents there are (lib/agentPicker.ts). With no
 * search the rows are the recent agents; typing shows the best five matches,
 * and "See all N results" opens the search panel (AgentSearchDialog) with every
 * match, paged. "Browse all agents" opens the Agents section.
 * Arrow keys move, Enter picks (the picker stays open for the effort),
 * Escape or a click outside closes.
 *
 * When the agent's model takes a reasoning effort, the trigger shows the level
 * beside the name and the panel ends with the effort slider: the effort is a
 * fact of the agent, so it is chosen where the agent is.
 */
export function AgentPicker({
  agents,
  selectedId,
  onPick,
  onBrowseAll,
  open,
  onOpenChange,
  triggerRef,
  effort,
}: {
  agents: Agent[];
  selectedId: string;
  onPick: (id: string) => void;
  /** Opens the Agents section; the row is left out without it. */
  onBrowseAll?: () => void;
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  triggerRef?: React.Ref<HTMLButtonElement>;
  /** The selected agent's reasoning effort; left out (or no levels) hides it. */
  effort?: {
    efforts: readonly EffortLevel[];
    effort: EffortLevel | null;
    onChange: (level: EffortLevel) => void;
  };
}) {
  const { t } = useTranslation("chat");
  const [query, setQuery] = React.useState("");
  // The search panel: open with the query it was opened from.
  const [panel, setPanel] = React.useState<{ open: boolean; query: string }>({
    open: false,
    query: "",
  });
  // Read when the picker opens, so a pick made in another tab shows up.
  const [recentIds, setRecentIds] = React.useState<string[]>([]);
  React.useEffect(() => {
    if (!open) return;
    setRecentIds(readRecentAgentIds());
    setQuery("");
  }, [open]);

  const selected = agents.find((agent) => agent.id === selectedId);
  const level = effort && effort.efforts.length > 0 ? effort.effort : null;
  const searching = query.trim().length > 0;
  const { rows, total } = React.useMemo(
    () =>
      searching
        ? searchPickerAgents(agents, query)
        : { rows: pickerDefaults(agents, selectedId, recentIds), total: 0 },
    [agents, query, searching, selectedId, recentIds],
  );

  // A pick keeps the picker open, so the effort below can be set next; it
  // closes on a click outside, Escape or the trigger. The search is cleared
  // so the effort footer (hidden while searching) comes back.
  const pick = (id: string) => {
    rememberAgentPick(id);
    setQuery("");
    if (id !== selectedId) onPick(id);
  };
  const browseAll = () => {
    onOpenChange?.(false);
    onBrowseAll?.();
  };
  const seeAll = () => {
    onOpenChange?.(false);
    setPanel({ open: true, query });
  };

  return (
    <>
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <button
            ref={triggerRef}
            type="button"
            data-tour="agent"
            aria-label={
              level
                ? t("agentPicker.triggerEffortAria", {
                    name: selected?.name ?? t("agentPicker.noneSelected"),
                    effort: EFFORT_LABELS[level],
                  })
                : t("agentPicker.triggerAria", { name: selected?.name ?? t("agentPicker.noneSelected") })
            }
            // Width hugs the agent name: the trigger is followed by the "might be
            // inactive" indicator, which must sit next to the chevron.
            className={cn(
              // Hugs the name, up to the header's free width (its group
              // grows; min-w-0 lets it give way before the actions do).
              "flex h-11 w-auto min-w-0 max-w-full items-center gap-2 rounded-xl px-3 text-foreground focus-ring md:max-w-[22rem]",
              INTERACTIVE_SURFACE,
            )}
          >
            <span
              className={cn(
                "min-w-0 truncate text-lg",
                selected ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {selected ? selected.name : t("agentPicker.select")}
            </span>
            {/* The effort in a word, quieter than the name; a phone keeps the name alone. */}
            {level ? (
              <span className="hidden shrink-0 text-sm text-muted-foreground sm:inline">
                {EFFORT_SHORT_LABELS[level]}
              </span>
            ) : null}
            <ChevronDown className="h-4 w-4 shrink-0 opacity-50" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent
          className="w-[19rem] p-0"
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <Command shouldFilter={false} loop className="rounded-xl bg-background">
            <CommandInput
              autoFocus
              value={query}
              onValueChange={setQuery}
              placeholder={t("agentPicker.searchPlaceholder")}
              aria-label={t("agentPicker.searchAria")}
            />
            <CommandPrimitive.List className="p-1.5" label={t("agentPicker.listLabel")}>
              {!searching && rows.length ? (
                <p className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  {t("agentPicker.recent")}
                </p>
              ) : null}
              {rows.map((agent) => {
                const Icon = agent.icon;
                const current = agent.id === selectedId;
                return (
                  <CommandItem
                    key={agent.id}
                    value={agent.id}
                    onSelect={() => pick(agent.id)}
                    title={agent.description || undefined}
                    className={ROW}
                  >
                    <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {agent.name}
                    </span>
                    {!agent.isActive ? (
                      <span className="shrink-0 text-[10px] uppercase tracking-wide text-amber-500">
                        {t("agentPicker.inactive")}
                      </span>
                    ) : agent.kind === "custom" ? (
                      <span className="shrink-0 rounded-full bg-muted px-1.5 py-px text-[10px] font-medium text-muted-foreground">
                        {t("agentPicker.custom")}
                      </span>
                    ) : null}
                    <Check
                      className={cn(
                        "h-3.5 w-3.5 shrink-0 text-primary",
                        current ? "opacity-100" : "opacity-0",
                      )}
                      aria-hidden
                    />
                  </CommandItem>
                );
              })}
              {searching && !rows.length ? (
                <p className="px-2.5 py-3 text-center text-xs text-muted-foreground">
                  {t("agentPicker.noMatch", { query: query.trim() })}
                </p>
              ) : null}
              {searching && total > PICKER_LIMIT ? (
                <CommandItem
                  value="__see_all__"
                  onSelect={seeAll}
                  className={cn(ROW, "font-medium text-primary")}
                >
                  <Search className="h-4 w-4 shrink-0" aria-hidden />
                  <span className="flex-1">{t("agentPicker.seeAll", { count: total })}</span>
                </CommandItem>
              ) : null}
              {onBrowseAll ? (
                <>
                  {/* alwaysRender: cmdk hides separators while a search is typed. */}
                  <CommandSeparator alwaysRender className="my-1.5 bg-border/60" />
                  <CommandItem
                    value="__browse_all__"
                    onSelect={browseAll}
                    className={cn(ROW, "text-muted-foreground")}
                  >
                    <AgentsIcon className="h-4 w-4 shrink-0" />
                    <span className="flex-1">{t("agentPicker.browseAll")}</span>
                    {agents.length > PICKER_LIMIT ? (
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {agents.length}
                      </span>
                    ) : null}
                  </CommandItem>
                </>
              ) : null}
            </CommandPrimitive.List>
          </Command>
          {/* Outside the Command: cmdk takes the arrow keys of everything inside it. */}
          {effort && level && !searching ? (
            <EffortScale
              efforts={effort.efforts}
              effort={level}
              onChange={effort.onChange}
              className="border-t border-border/60 px-4 pb-2.5 pt-3"
            />
          ) : null}
        </PopoverContent>
      </Popover>
      <AgentSearchDialog
        open={panel.open}
        onOpenChange={(next) => setPanel((prev) => ({ ...prev, open: next }))}
        agents={agents}
        selectedId={selectedId}
        initialQuery={panel.query}
        onPick={(id) => {
          rememberAgentPick(id);
          if (id !== selectedId) onPick(id);
        }}
        onBrowseAll={onBrowseAll}
      />
    </>
  );
}
