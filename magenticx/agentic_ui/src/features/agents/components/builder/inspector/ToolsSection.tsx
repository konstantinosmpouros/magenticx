import { useMemo, type MouseEvent } from "react";
import { AlertTriangle, Loader2, RotateCw, Trash2, Wrench } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { HelpTip } from "@/shared/ui/help-tip";
import { PREMIUM_MENU_CLASS } from "@/shared/ui/premium-modal-shell";
import { Skeleton } from "@/shared/ui/skeleton";
import type { AgentDraftSubAgent } from "@/shared/lib/types";
import { ROOT_UID, fieldId } from "@/features/agents/lib/agentIssues";
import { toolsTabGroups } from "@/features/agents/lib/toolGroups";
import { useToolGroupFilter } from "@/features/agents/hooks/useToolGroupFilter";
import { useBuilder } from "../builderContext";
import { EmptyNote, FieldIssues } from "./fields";
import { ICON_BUTTON } from "@/shared/lib/consts/panel";
import {
  BuiltinsFoldCard,
  Eyebrow,
  FilterSummary,
  ToolGroupCard,
} from "@/features/agents/components/tools/ToolGroupList";
import { ToolsSearchBar, type ShowOption, type SourceWords } from "@/features/agents/components/tools/ToolsFilter";

const TOOLS_SHOW: ShowOption[] = [
  { id: "all", label: "All", summary: "All tools" },
  { id: "on", label: "On", summary: "Showing tools that are on" },
  { id: "off", label: "Off", summary: "Showing tools that are off" },
];
const TOOLS_SUMMARIES = { on: TOOLS_SHOW[1].summary, off: TOOLS_SHOW[2].summary };
const SERVER_WORDS: SourceWords = { heading: "Server", all: "All servers", find: "Find a server" };

/**
 * The main agent's Tools tab: the tools of the user's own MCP servers, each
 * switched on or off for this agent, and the built-ins every agent has.
 *
 * MCP tools start off. What is switched here is kept in builder state — not in
 * the draft or its YAML — and saved after the agent itself as this user's
 * per-agent choices (`lib/builderMcpTools.ts` says why). Each server is a card
 * (`ToolGroupList`, shared with Approvals) like on the Plugins page: logo with its status dot, "host · 3 of 46 on", one
 * switch for the whole server and an arrow that opens its tools. A server that
 * needs a sign-in or a key, is off, or can't be reached says so and links to
 * Plugins; its tools can't be switched until it works.
 *
 * MCP tools an imported definition declares in `tools:` stay listed under
 * "In the definition", where they can be removed as before. Sub-agents keep
 * their own form (SubagentForm); this tab is the main agent's only.
 */
export function ToolsSection() {
  const { draft, dispatch, catalogs, issuesFor, mcp } = useBuilder();
  const issues = issuesFor(ROOT_UID, "tools");
  const groups = useMemo(() => toolsTabGroups(mcp.servers), [mcp.servers]);
  const filter = useToolGroupFilter(groups, { summaries: TOOLS_SUMMARIES });

  const openPlugins = (event: MouseEvent) => {
    event.preventDefault();
    mcp.openPlugins();
  };

  return (
    <div data-tour="agent-tools" className="flex flex-col gap-4">
      {mcp.saveFailed ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl border border-destructive/40 bg-destructive/[0.06] px-4 py-3"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0 text-destructive" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold text-foreground">
              The agent is saved, but these tool choices aren&apos;t yet
            </p>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              Until they are, its MCP tools stay as they were.
            </p>
          </div>
          <button
            type="button"
            onClick={mcp.onRetry}
            disabled={mcp.retrying}
            className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-ring disabled:opacity-60 [@media(pointer:coarse)]:min-h-11"
          >
            {mcp.retrying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <RotateCw className="h-3.5 w-3.5" aria-hidden />
            )}
            Retry
          </button>
        </div>
      ) : null}

      <div>
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="text-[15px] font-semibold text-foreground">Tools</h3>
            <HelpTip label="Tools" contentClassName={PREMIUM_MENU_CLASS}>
              <p>
                Tools come from the MCP servers you add in Plugins. What you switch on here is saved
                for you, for this agent, once it is created or committed. It is not written into the
                agent&apos;s definition, so a shared or exported agent never points at your servers.
              </p>
            </HelpTip>
          </div>
          <span className="flex-shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium tabular-nums text-primary">
            {mcp.onCount} on
          </span>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Your MCP servers&apos; tools start off. Switch on the ones this agent may use. They&apos;re
          saved with the agent and show up in Approvals.
        </p>
      </div>
      <div id={fieldId(ROOT_UID, "tools")} tabIndex={-1} className="focus-visible:outline-none">
        <FieldIssues issues={issues} />
      </div>

      {groups.length ? (
        <ToolsSearchBar
          query={filter.query}
          onQuery={filter.setQuery}
          show={filter.show}
          onShow={filter.setShow}
          showOptions={TOOLS_SHOW}
          sources={groups}
          sourceWords={SERVER_WORDS}
          picked={filter.picked}
          onPicked={filter.setPicked}
        />
      ) : null}
      <FilterSummary words={filter.words} count={filter.shownCount} onClear={filter.clearFilters} />

      <section aria-label="MCP servers" className="flex flex-col gap-2">
        <Eyebrow title="MCP servers" aside={groups.length ? `${groups.length} added` : null} />
        {mcp.loading ? (
          <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading your MCP servers">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-[4.25rem] rounded-2xl" />
            ))}
          </div>
        ) : mcp.failed ? (
          <EmptyNote>
            Your MCP servers couldn&apos;t be loaded.{" "}
            <button type="button" onClick={mcp.retry} className="font-medium text-primary hover:underline focus-ring">
              Try again
            </button>
          </EmptyNote>
        ) : !groups.length ? (
          <EmptyNote>
            You haven&apos;t added an MCP server yet. Add one in{" "}
            <a href={mcp.pluginsHref} onClick={openPlugins} className="font-medium text-primary hover:underline focus-ring">
              Plugins
            </a>
            , then switch its tools on here.
          </EmptyNote>
        ) : !filter.shown.length ? (
          <EmptyNote>
            {filter.query.trim() ? `No tool matches “${filter.query.trim()}”.` : "No tool fits these filters."}
          </EmptyNote>
        ) : (
          <ul className="flex flex-col gap-2">
            {filter.shown.map((group) => (
              <ToolGroupCard
                key={group.id}
                group={group}
                query={filter.query}
                open={filter.isOpen(group)}
                onToggleOpen={() => filter.toggleOpen(group.id)}
                word="on"
                rowLabel={(row) => `${row.name}: ${row.on ? "on" : "off"} for this agent`}
                groupLabel={(state) =>
                  `${group.name}: ${state === "on" ? "switch every tool off" : "switch every tool on"}`
                }
                onSetRows={mcp.setToolsOn}
                pluginsHref={mcp.pluginsHref}
                onOpenPlugins={openPlugins}
              />
            ))}
          </ul>
        )}
      </section>

      {draft.tools.length ? (
        <DeclaredTools
          keys={draft.tools}
          subagents={draft.subagents}
          onRemove={(key) => dispatch({ type: "remove-tool", key })}
        />
      ) : null}

      <section aria-label="Built-in tools" className="flex flex-col gap-2">
        <Eyebrow title="Built-in" aside="always on" />
        <BuiltinsFoldCard
          tools={catalogs.builtins.map((tool) => ({
            name: tool.name,
            description: `${tool.description || tool.group}${tool.mainOnly ? " · main agent only" : ""}`,
          }))}
        />
      </section>

      <p className="px-1 text-xs leading-relaxed text-muted-foreground">
        Add or remove servers in{" "}
        <a href={mcp.pluginsHref} onClick={openPlugins} className="font-medium text-foreground/90 hover:underline focus-ring">
          Plugins
        </a>
        .
      </p>
    </div>
  );
}

/**
 * MCP tools the definition itself names in `tools:` (an imported YAML): they
 * load with the agent, so they stay listed and removable, apart from the
 * per-agent picks above.
 */
function DeclaredTools({
  keys,
  subagents,
  onRemove,
}: {
  keys: string[];
  subagents: AgentDraftSubAgent[];
  onRemove: (key: string) => void;
}) {
  return (
    <section aria-label="Tools in the definition" className="flex flex-col gap-2">
      <Eyebrow title="In the definition" aside={keys.length} />
      <ul className="flex flex-col gap-1.5">
        {keys.map((key) => {
          const below = countUsesBelow(subagents, key);
          return (
            <li
              key={key}
              className="flex items-center gap-2.5 rounded-xl border border-border/60 bg-background/60 px-3 py-2"
            >
              <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Wrench className="h-3.5 w-3.5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <code className="block break-all font-mono text-[13px] font-medium text-foreground">
                  {key.slice(key.indexOf("/") + 1)}
                </code>
                <span className="block truncate text-xs text-muted-foreground">
                  {key.slice(0, Math.max(0, key.indexOf("/"))) || "MCP"}
                </span>
              </span>
              <button
                type="button"
                className={cn(ICON_BUTTON, "hover:text-destructive")}
                aria-label={`Remove ${key}${below ? ` (also from ${below} sub-agent${below === 1 ? "" : "s"})` : ""}`}
                title={below ? `Also removed from ${below} sub-agent${below === 1 ? "" : "s"}` : "Remove"}
                onClick={() => onRemove(key)}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** How many sub-agents, at any depth, list this tool themselves. */
const countUsesBelow = (nodes: AgentDraftSubAgent[], key: string): number =>
  nodes.reduce(
    (sum, node) => sum + (node.tools.includes(key) ? 1 : 0) + countUsesBelow(node.subagents ?? [], key),
    0,
  );
