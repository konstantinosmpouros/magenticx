import { useState } from "react";
import { Eye, Hand, Pencil, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ToggleSwitch } from "@/shared/ui/surfaces";
import { cn } from "@/shared/lib/utils";
import type { McpServerTool, McpToolRule } from "@/shared/lib/types";
import { toolGroups } from "@/features/plugins/lib/connectorAccess";

/** Tools a group shows before "Show all". */
const GROUP_SHOWN = 4;
const ICONS: Record<McpToolRule, LucideIcon> = { read: Eye, write: Pencil, guarded: Hand };

/**
 * What a connector's tools can do (plan 53), the same before and after it is
 * connected: grouped by what they do to the account, each in plain words.
 * Connected, each has a switch that takes it out of every agent (one agent's
 * own choice is on that agent's page). `dense` is the Connect
 * dialog's: the words alone, every tool, in a box that scrolls. `partial`
 * is a list that may not be whole, so nothing is counted.
 */
export function ConnectorTools({
  name,
  tools,
  dense,
  partial,
  off,
  onSwitch,
}: {
  name: string;
  tools: readonly McpServerTool[];
  dense?: boolean;
  partial?: boolean;
  /** Once connected: the tools switched off for every agent, and the switch. */
  off?: ReadonlySet<string>;
  onSwitch?: (toolName: string, on: boolean) => void;
}) {
  const { t } = useTranslation("plugins");
  const [all, setAll] = useState(false);
  const groups = toolGroups(tools);
  const open = dense || all;
  const hidden = open ? 0 : groups.reduce((sum, group) => sum + Math.max(0, group.tools.length - GROUP_SHOWN), 0);
  return (
    <div
      role="group"
      aria-label={t("serverTools.listLabel", { name })}
      // A box that scrolls is reached from the keyboard too.
      tabIndex={dense ? 0 : undefined}
      className={cn(
        "overflow-hidden rounded-[1.4rem] border border-border/70 bg-card",
        dense && "max-h-[13.5rem] overflow-y-auto overscroll-contain rounded-2xl focus-ring",
      )}
    >
      {groups.map(({ rule, tools: inGroup }) => {
        const Icon = ICONS[rule];
        // "Without asking" and "always asks" are our own rules: a service nobody reviewed only reads or changes.
        const label = rule !== "guarded" && inGroup.every((tool) => !tool.rule) ? t(`connectors.plainRules.${rule}`) : t(`connectors.rules.${rule}`);
        return (
          <section key={rule} aria-label={label} className="border-b border-border/50 last:border-b-0">
            <h4 className={cn("flex items-center gap-2 px-4 pb-1 pt-3 text-[12.5px] font-semibold text-foreground", !dense && "sm:px-5")}>
              <Icon className={cn("h-3.5 w-3.5 shrink-0", rule === "guarded" ? "text-warning" : "text-muted-foreground")} aria-hidden />
              {label}
              {partial ? null : <span className="font-normal tabular-nums text-muted-foreground">{inGroup.length}</span>}
            </h4>
            <ul className={cn("pb-2.5", dense ? "pl-[2.375rem] pr-4" : "px-4 sm:px-5")}>
              {(open ? inGroup : inGroup.slice(0, GROUP_SHOWN)).map((tool) => (
                <li
                  key={tool.name}
                  className={cn(
                    dense
                      ? "py-0.5 text-[12.5px] leading-snug text-muted-foreground"
                      : onSwitch
                        ? "flex min-h-9 items-center gap-x-4 py-1 pl-[1.375rem]"
                        : "flex flex-col gap-x-4 py-1.5 pl-[1.375rem] sm:flex-row sm:items-baseline sm:justify-between",
                  )}
                >
                  {dense ? (
                    tool.description || tool.name
                  ) : (
                    <>
                      <span
                        className={cn(
                          "line-clamp-2 min-w-0 text-[13px] leading-snug",
                          onSwitch && "flex-1",
                          off?.has(tool.name) ? "text-muted-foreground" : "text-foreground",
                        )}
                      >
                        {tool.description || tool.name}
                      </span>
                      {tool.description ? (
                        <span className={cn("min-w-0 truncate font-mono text-[11.5px] text-muted-foreground sm:max-w-[45%] sm:shrink-0", onSwitch && "max-sm:hidden")}>{tool.name}</span>
                      ) : null}
                      {onSwitch ? (
                        <ToggleSwitch
                          size="sm"
                          checked={!off?.has(tool.name)}
                          onToggle={() => onSwitch(tool.name, Boolean(off?.has(tool.name)))}
                          label={t("aside.onForAgentsNamed", { name: tool.name })}
                        />
                      ) : null}
                    </>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {hidden ? (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="min-h-11 w-full border-t border-border/50 text-[13px] font-medium text-primary hover:bg-[hsl(var(--hover-surface))] focus-ring"
        >
          {partial ? t("connectors.showMore") : t("connectors.showAll", { count: tools.length })}
        </button>
      ) : null}
    </div>
  );
}
