import * as React from "react";
import { Bot, Check, ChevronsUpDown } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import type { Agent } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/shared/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { INPUT } from "@/features/workflows/lib/builder/consts";
import { agentGroups, agentKindLabel } from "@/features/workflows/lib/builder/agentStep";
import { useTranslation } from "react-i18next";

const TILE = "flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary";

/** An agent's icon in the primary tile (the preview's agent picker). */
function AgentTile({ agent, className }: { agent: Agent | null; className?: string }) {
  const Icon = agent?.icon ?? Bot;
  return (
    <span className={cn(TILE, className)} aria-hidden>
      <Icon className="h-4 w-4" />
    </span>
  );
}

/**
 * An agent step's agent (`"x-widget": "agent"`, plan 50 R9): a searchable
 * list of the agents the user can run — theirs first, then the platform's —
 * each with its icon, name and a line about it, from the agents the
 * workspace already holds (no request of its own). The trigger shows the
 * picked agent; one no longer listed (deleted, not theirs) stays shown by its
 * id with a note, so nothing is lost until another is picked.
 */
export function AgentField({
  id,
  value,
  onChange,
  invalid,
  describedBy,
}: {
  id: string;
  /** The config's `agent_id` ("" when none). */
  value: string;
  onChange: (agentId: string) => void;
  invalid?: boolean;
  describedBy?: string;
}) {
  const { t } = useTranslation("workflows");
  const agents = useWorkspaceStore((s) => s.agents);
  const [open, setOpen] = React.useState(false);
  const groups = React.useMemo(() => agentGroups(agents), [agents]);
  const picked = agents.find((agent) => agent.id === value) ?? null;
  const missing = Boolean(value) && !picked && agents.length > 0;

  return (
    <div className="min-w-0">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            id={id}
            type="button"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            className={cn(INPUT, "flex min-w-0 items-center gap-2.5 py-1.5 pl-1.5 text-left")}
          >
            <AgentTile agent={picked} className={cn(!picked && "bg-muted text-muted-foreground")} />
            <span className="min-w-0 flex-1">
              <span className={cn("block truncate text-[13.5px] font-medium", !value && "text-muted-foreground/80")}>
                {picked?.name ?? (value || t("agentField.pick"))}
              </span>
              {picked ? (
                <span className="block truncate text-[12px] text-muted-foreground">
                  {[agentKindLabel(picked), picked.description].filter(Boolean).join(" · ")}
                </span>
              ) : null}
            </span>
            <ChevronsUpDown className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-[var(--radix-popover-trigger-width)] min-w-72 max-w-[calc(100vw-2rem)] p-0"
        >
          <Command>
            <CommandInput placeholder={t("agentField.find")} />
            <CommandList className="max-h-80">
              <CommandEmpty>{agents.length ? t("agentField.noMatch") : t("agentField.none")}</CommandEmpty>
              {groups.map((group) => (
                <CommandGroup key={group.id} heading={t(group.label)}>
                  {group.agents.map((agent) => (
                    <CommandItem
                      key={agent.id}
                      value={`${agent.name} ${agent.id}`}
                      onSelect={() => {
                        onChange(agent.id);
                        setOpen(false);
                      }}
                      className="gap-2.5 py-2"
                    >
                      <AgentTile agent={agent} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium">{agent.name}</span>
                        {agent.description ? (
                          <span className="block truncate text-[12px] text-muted-foreground">{agent.description}</span>
                        ) : null}
                      </span>
                      {agent.id === value ? <Check className="h-4 w-4 flex-shrink-0 text-primary" aria-hidden /> : null}
                    </CommandItem>
                  ))}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {missing ? (
        <p className="mt-1.5 text-xs leading-relaxed text-[hsl(var(--warning))]">
          {t("agentField.missing")}
        </p>
      ) : null}
    </div>
  );
}
