import { type ReactNode, useMemo } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { AlertCircle, CheckCircle2, ShieldCheck, Wrench } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { Agent, AgentToolRow, CustomAgentSummary, McpServer } from "@/shared/lib/types";
import { gateRowsFromTools } from "@/features/agents/lib/approvalGates";
import { modelLabel } from "@/features/agents/lib/agentSpec";
import { useModelOptions } from "@/features/agents/hooks/useModelOptions";
import type { DetailSection } from "@/features/agents/lib/routes";
import { ToolList } from "./ToolList";
import { AgentApprovals } from "./AgentApprovals";
import { SoftPanel } from "@/shared/ui/surfaces";
import { UnderlineTabs, type UnderlineTab } from "@/shared/ui/underline-tabs";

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
 * always on). Skills is which installed skills it uses (AgentSkills, plan 39).
 * Approvals is "Ask first" (AgentApprovals, plan 39): only the tools that are
 * on. Both are drawn with the builder's own cards, so the agent reads the same
 * in the builder and on its page.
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
  onSetApprovals,
  mcpServers = [],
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
  /** "Ask first" for a whole card in one request; `busyKey` marks it busy while it saves. */
  onSetApprovals?: (busyKey: string, rows: AgentToolRow[], on: boolean) => void;
  /** The user's MCP servers (Plugins): the cards' logos, status and order. */
  mcpServers?: McpServer[];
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
  /** Plugins, linked from the Tools tab ("Install more servers"). */
  pluginsHref?: string;
}) {
  const { t } = useTranslation("agents");
  const reduceMotion = useReducedMotion();
  const models = useModelOptions();

  const enabledCount = useMemo(() => tools.filter((tool) => tool.enabled).length, [tools]);
  const gateRows = useMemo(() => gateRowsFromTools(tools), [tools]);
  // What the Approvals tab lists as asking you: the tools on that you selected,
  // plus the ones that always ask (helpers, which never ask, are not counted).
  const gatedCount = useMemo(
    () => gateRows.filter((row) => (row.gateable || row.locked) && (row.on || row.locked)).length,
    [gateRows],
  );

  const tabs: UnderlineTab<DetailSection>[] = [
    { id: "overview", label: t("detail.tabs.overview") },
    { id: "tools", label: t("detail.tabs.tools"), count: enabledCount || null },
    // Which installed skills it uses — a deep-agent concept, like its tools.
    ...(configurable ? [{ id: "skills" as const, label: t("detail.tabs.skills"), count: skillCount || null }] : []),
    { id: "approvals", label: t("detail.tabs.approvals"), count: gatedCount || null },
    // What it remembers about the user — a deep-agent concept, like its tools.
    ...(configurable ? [{ id: "memory" as const, label: t("detail.tabs.memory") }] : []),
    // Saved versions of the definition — only an agent you own has one.
    ...(mine ? [{ id: "history" as const, label: t("detail.tabs.history") }] : []),
  ];

  const toolByKey = useMemo(() => new Map(tools.map((tool) => [tool.key, tool])), [tools]);

  return (
    <section className="space-y-5">
      <UnderlineTabs tabs={tabs} value={section} onChange={onSectionChange} label={t("detail.sections")} />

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
        >
          {section === "tools" && !configurable ? (
            <SoftPanel className="px-6 py-10 text-center">
              <span className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-2xl bg-muted/50 text-muted-foreground">
                <Wrench size={18} aria-hidden />
              </span>
              <p className="text-sm font-semibold text-foreground">{t("detail.noToolControls")}</p>
              <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
                {t("detail.noToolControlsBody", { name: agent.name, type: agent.type ?? "non-deep" })}
              </p>
            </SoftPanel>
          ) : null}

          {section === "tools" && configurable ? (
            <ToolList
              tools={tools}
              servers={mcpServers}
              loading={loading && tools.length === 0}
              togglingKey={togglingKey}
              onToggle={onToggleTool}
              onSetAll={onSetToolsEnabled}
              pluginsHref={pluginsHref}
            />
          ) : null}

          {section === "overview" ? (
            <div className="space-y-3">
              {/* Two tiles, not the usual three-across: these are the only two
                  numbers that change as the user configures the agent, and the
                  rest is fixed metadata that belongs in a list, not a card. */}
              {configurable ? (
                <div className="grid grid-cols-2 gap-3">
                  <SoftPanel className="px-5 py-4">
                    <p className="text-xs text-muted-foreground">{t("detail.toolsOn")}</p>
                    <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
                      {enabledCount}
                      <span className="ml-1 text-sm font-normal text-muted-foreground">
                        {t("detail.ofTotal", { total: tools.length })}
                      </span>
                    </p>
                  </SoftPanel>
                  <SoftPanel className="px-5 py-4">
                    <p className="text-xs text-muted-foreground">{t("detail.askSelected")}</p>
                    <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
                      {gatedCount}
                    </p>
                  </SoftPanel>
                </div>
              ) : null}

              <SoftPanel className="divide-y divide-border/40 overflow-hidden">
                {[
                  { label: t("detail.rows.type"), value: agentTypeLabel(agent.type) },
                  // A custom agent's definition, from the list summary; absent
                  // when the bridge did not send it, rather than shown as "—".
                  ...(summary?.model ? [{ label: t("detail.rows.model"), value: modelLabel(summary.model, models) }] : []),
                  ...(typeof summary?.skillCount === "number"
                    ? [{ label: t("detail.rows.skills"), value: String(summary.skillCount) }]
                    : []),
                  ...(typeof summary?.subagentCount === "number"
                    ? [{ label: t("detail.rows.subagents"), value: String(summary.subagentCount) }]
                    : []),
                  { label: t("detail.rows.version"), value: versionLabel ?? agent.version ?? "—" },
                  { label: t("detail.rows.source"), value: mine ? t("detail.rows.yours") : t("detail.rows.builtIn") },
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
                  {t("detail.mineNote")}
                </p>
              ) : null}
              {/* The model comes after what the agent is: the stats and details first. */}
              {model ? <div className="pt-3">{model}</div> : null}
            </div>
          ) : null}

          {section === "skills" && configurable ? skills : null}

          {section === "memory" && configurable ? memory : null}

          {section === "history" && mine ? history : null}

          {section === "approvals" ? (
            configurable ? (
              <AgentApprovals
                rows={gateRows}
                servers={mcpServers}
                loading={loading && tools.length === 0}
                togglingKey={togglingKey}
                onToggle={(gate, on) => {
                  const row = toolByKey.get(gate.key);
                  if (row && row.approval !== on) onToggleApproval(row);
                }}
                onSetGroup={
                  onSetApprovals
                    ? (busyKey, gates, on) =>
                        onSetApprovals(
                          busyKey,
                          gates.flatMap((gate) => toolByKey.get(gate.key) ?? []),
                          on,
                        )
                    : undefined
                }
              />
            ) : (
              <SoftPanel className="px-6 py-10 text-center">
                <span className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-2xl bg-muted/50 text-muted-foreground">
                  <ShieldCheck size={18} aria-hidden />
                </span>
                <p className="text-sm font-semibold text-foreground">{t("detail.nothingToApprove")}</p>
                <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
                  {t("detail.nothingToApproveBody", { name: agent.name, type: agent.type ?? "non-deep" })}
                </p>
              </SoftPanel>
            )
          ) : null}
        </motion.div>
      </AnimatePresence>
    </section>
  );
}
