import { type ReactNode, useMemo } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { AlertCircle, CheckCircle2, ShieldCheck, Wrench } from "lucide-react";

import { cn } from "@/shared/lib/utils";

import type { Agent, AgentToolRow, CustomAgentSummary } from "@/shared/lib/types";
import { gateRowsFromTools } from "@/features/agents/lib/approvalGates";
import { modelLabel } from "@/features/agents/lib/agentSpec";
import { useModelOptions } from "@/features/agents/hooks/useModelOptions";
import type { DetailSection } from "@/features/agents/lib/routes";
import { SectionTabs, type SectionTab } from "./SectionTabs";
import { ToolList } from "./ToolList";
import { ApprovalsTable } from "./ApprovalsTable";
import { SoftPanel } from "@/shared/ui/surfaces";

/**
 * One agent's configuration, as sections rather than a stack of cards — the
 * body of the agent's page (`/agents/:agentId`), which owns the header, the
 * actions and which section is open (`?section=`).
 *
 * This is where the old tool-toggle screen lives now. It used to be the tab's
 * landing page, which put a secondary task (switching individual tools on and
 * off) in front of the primary one (seeing what agents exist). Here it is one
 * section of one agent.
 *
 * Tools lists whether the agent may use each tool (ToolList; prebuilt tools are
 * locked on). Skills is which installed skills it uses (AgentSkills, plan 39).
 * Approvals is the "Ask first" table (ApprovalsTable, plan 39): only
 * the tools that are on, each with what happens under your current mode.
 */

export type { DetailSection };

/**
 * The manifest's raw lifecycle type, in sentence case.
 *
 * The server speaks in lowercase internal names ("deep agent") because they are
 * registry keys; rendering them verbatim on the page reads like a leaked
 * implementation detail.
 */
const agentTypeLabel = (raw?: string): string => {
  if (!raw) return "—";
  return raw.charAt(0).toUpperCase() + raw.slice(1);
};

export function AgentDetail({
  agent,
  mine,
  configurable,
  tools,
  loading,
  error,
  togglingKey,
  onToggleTool,
  onSetToolsEnabled,
  onToggleApproval,
  section,
  onSectionChange,
  notice,
  summary = null,
  skills = null,
  skillCount = null,
  memory = null,
  history = null,
  model = null,
  versionLabel = null,
  pluginsHref,
}: {
  agent: Agent;
  mine: boolean;
  /**
   * Whether this agent has a per-agent tool model at all. Only deep agents do:
   * the five gated builtins and the `interrupt_on` map are deep-agent concepts,
   * so a LangGraph agent has neither tools to toggle nor approvals to set.
   */
  configurable: boolean;
  tools: AgentToolRow[];
  loading: boolean;
  error: string | null;
  togglingKey: string | null;
  onToggleTool: (row: AgentToolRow) => void;
  /** Turn a whole source on or off; `busyKey` marks it busy while it saves. */
  onSetToolsEnabled?: (busyKey: string, rows: AgentToolRow[], on: boolean) => void;
  onToggleApproval: (row: AgentToolRow) => void;
  /** The open section; the page keeps it in the URL. */
  section: DetailSection;
  onSectionChange: (section: DetailSection) => void;
  /** A one-line confirmation above the sections, e.g. after creating the agent. */
  notice?: string | null;
  /** A custom agent's model and counts, when the list summary has them. */
  summary?: CustomAgentSummary | null;
  /** The Skills section's body (the page owns its data); deep agents only. */
  skills?: ReactNode;
  /** How many installed skills this agent uses, for the tab's count; null until known. */
  skillCount?: number | null;
  /** The Memory section's body (the page owns its data); deep agents only. */
  memory?: ReactNode;
  /** The History section's body (the page owns its data); your own agents only. */
  history?: ReactNode;
  /** The Overview's Model section (the page owns its data): this user's model per slot (plan 47). */
  model?: ReactNode;
  /**
   * What the Overview's Version row shows instead of the spec's `version`: for
   * your own agent, its latest saved version number. A custom agent's spec
   * version is always 1.0.0, which reads as if no save had ever happened.
   */
  versionLabel?: string | null;
  /** Plugins → MCP servers, linked from the Tools tab ("Install more servers"). */
  pluginsHref?: string;
}) {
  const reduceMotion = useReducedMotion();
  const models = useModelOptions();

  const enabledCount = useMemo(() => tools.filter((t) => t.enabled).length, [tools]);
  const gateRows = useMemo(() => gateRowsFromTools(tools), [tools]);
  // What the Approvals tab lists as asking you: the tools on that you selected,
  // plus the ones that always ask (helpers, which never ask, are not counted).
  const gatedCount = useMemo(
    () => gateRows.filter((row) => (row.gateable || row.locked) && (row.on || row.locked)).length,
    [gateRows],
  );

  const tabs: SectionTab<DetailSection>[] = [
    { id: "overview", label: "Overview" },
    { id: "tools", label: "Tools", count: enabledCount },
    // Which installed skills it uses — a deep-agent concept, like its tools.
    ...(configurable ? [{ id: "skills" as const, label: "Skills", count: skillCount }] : []),
    { id: "approvals", label: "Approvals", count: gatedCount },
    // What it remembers about the user — a deep-agent concept, like its tools.
    ...(configurable ? [{ id: "memory" as const, label: "Memory" }] : []),
    // Saved versions of the definition — only an agent you own has one.
    ...(mine ? [{ id: "history" as const, label: "History" }] : []),
  ];

  // The Tools and Approvals tabs take the page's height so only their tool list
  // scrolls (AgentPage stops the page scrolling for them).
  const fill = (section === "tools" || section === "approvals") && configurable;

  return (
    <section className={cn(fill ? "flex h-full min-h-0 flex-col gap-5" : "space-y-5")}>
      <div className="border-b border-border/50">
        <SectionTabs
          tabs={tabs}
          active={section}
          onSelect={onSectionChange}
        />
      </div>

      {notice ? (
        <SoftPanel className="flex items-start gap-3 px-4 py-3">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-primary" aria-hidden />
          <p className="text-sm text-muted-foreground" role="status">
            {notice}
          </p>
        </SoftPanel>
      ) : null}

      {error ? (
        <SoftPanel className="flex items-start gap-3 px-4 py-3">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-destructive" aria-hidden />
          <p className="text-sm text-muted-foreground">{error}</p>
        </SoftPanel>
      ) : null}

      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={section}
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
          transition={{ duration: 0.18, ease: "easeOut" }}
          className={fill ? "min-h-0 flex-1" : undefined}
        >
          {section === "tools" && !configurable ? (
            <SoftPanel className="px-6 py-10 text-center">
              <span className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-2xl bg-muted/50 text-muted-foreground">
                <Wrench size={18} aria-hidden />
              </span>
              <p className="text-sm font-semibold text-foreground">No tool controls</p>
              <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
                {agent.name} is a {agent.type ?? "non-deep"} agent. Its tools are fixed by its
                graph, so there is nothing to switch on or off per conversation.
              </p>
            </SoftPanel>
          ) : null}

          {section === "tools" && configurable ? (
            <ToolList
              tools={tools}
              loading={loading && tools.length === 0}
              togglingKey={togglingKey}
              onToggle={onToggleTool}
              onSetAll={onSetToolsEnabled}
              emptyHint="Install an MCP server in Plugins, or give this agent tools when you edit it."
              pluginsHref={pluginsHref}
            />
          ) : null}

          {section === "overview" ? (
            <div className="space-y-3">
              {model ? <div className="pb-3">{model}</div> : null}
              {/* Two tiles, not the usual three-across: these are the only two
                  numbers that change as the user configures the agent, and the
                  rest is fixed metadata that belongs in a list, not a card. */}
              {configurable ? (
                <div className="grid grid-cols-2 gap-3">
                  <SoftPanel className="px-5 py-4">
                    <p className="text-xs text-muted-foreground">Tools on</p>
                    <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
                      {enabledCount}
                      <span className="ml-1 text-sm font-normal text-muted-foreground">
                        of {tools.length}
                      </span>
                    </p>
                  </SoftPanel>
                  <SoftPanel className="px-5 py-4">
                    <p className="text-xs text-muted-foreground">Ask for selected tools</p>
                    <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
                      {gatedCount}
                    </p>
                  </SoftPanel>
                </div>
              ) : null}

              <SoftPanel className="divide-y divide-border/40 overflow-hidden">
                {[
                  { label: "Type", value: agentTypeLabel(agent.type) },
                  // A custom agent's definition, from the list summary; absent
                  // when the bridge did not send it, rather than shown as "—".
                  ...(summary?.model ? [{ label: "Model", value: modelLabel(summary.model, models) }] : []),
                  ...(typeof summary?.skillCount === "number"
                    ? [{ label: "Skills", value: String(summary.skillCount) }]
                    : []),
                  ...(typeof summary?.subagentCount === "number"
                    ? [{ label: "Sub-agents", value: String(summary.subagentCount) }]
                    : []),
                  { label: "Version", value: versionLabel ?? agent.version ?? "—" },
                  { label: "Source", value: mine ? "Yours" : "Built in" },
                  { label: "Status", value: agent.isActive ? "Available" : "Unavailable" },
                ].map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center justify-between gap-4 px-5 py-3.5"
                  >
                    <span className="text-sm text-muted-foreground">{row.label}</span>
                    <span className="text-sm font-medium tabular-nums text-foreground">
                      {row.value}
                    </span>
                  </div>
                ))}
              </SoftPanel>

              {mine ? (
                <p className="px-1 text-xs leading-relaxed text-muted-foreground">
                  This is your agent — its prompt, default model and sub-agents are changed by editing
                  it. The model it runs on for you, its tools and approvals are set here.
                </p>
              ) : (
                <p className="px-1 text-xs leading-relaxed text-muted-foreground">
                  A built-in agent. Its definition is fixed, but the model it runs on, the tools it may
                  use and which of them ask for approval are yours to set, for your account only.
                </p>
              )}
            </div>
          ) : null}

          {section === "skills" && configurable ? skills : null}

          {section === "memory" && configurable ? memory : null}

          {section === "history" && mine ? history : null}

          {section === "approvals" ? (
            configurable ? (
              <div className="flex h-full min-h-0 flex-col gap-2">
                <div className="min-h-0 flex-1">
                <ApprovalsTable
                  fill
                  rows={gateRows}
                  loading={loading && tools.length === 0}
                  togglingKey={togglingKey}
                  onToggle={(gate, on) => {
                    const row = tools.find((tool) => tool.key === gate.key);
                    if (row && row.approval !== on) onToggleApproval(row);
                  }}
                  emptyHint="This agent has no tools on to gate. Turn some on in Tools."
                />
                </div>
                <p className="shrink-0 px-1 text-xs leading-relaxed text-muted-foreground">
                  A selected tool pauses the run every time it is called, so selecting one the agent
                  uses constantly will interrupt you a lot. Switch the mode from the chip in the
                  composer (Shift+Tab). Scheduled runs use the mode set on the task.
                </p>
              </div>
            ) : (
              <SoftPanel className="px-6 py-10 text-center">
                <span className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-2xl bg-muted/50 text-muted-foreground">
                  <ShieldCheck size={18} aria-hidden />
                </span>
                <p className="text-sm font-semibold text-foreground">Nothing to approve</p>
                <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
                  {agent.name} is a {agent.type ?? "non-deep"} agent, so it has no per-tool approval
                  model. Any pause it asks for comes from its own graph.
                </p>
              </SoftPanel>
            )
          ) : null}
        </motion.div>
      </AnimatePresence>
    </section>
  );
}
