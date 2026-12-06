import { useCallback, useMemo } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Bot, CalendarClock, Download, Loader2, MessageSquarePlus, Pencil } from "lucide-react";

import { useAgentsPage } from "@/features/agents/context";
import { AgentNotFound, KindBadge, PageHeader } from "@/features/agents/components/page";
import { useEscapeTo, usePageTitle } from "@/features/agents/hooks/usePageChrome";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/features/agents/lib/styles";
import { cn } from "@/shared/lib/utils";
import { AgentDetail } from "@/features/agents/components/detail/AgentDetail";
import { AgentMemory } from "@/features/agents/components/detail/AgentMemory";
import { AgentHistory } from "@/features/agents/components/detail/AgentHistory";
import { AgentSkills } from "@/features/agents/components/detail/AgentSkills";
import { useAgentHistory } from "@/features/agents/hooks/useAgentHistory";
import { currentVersion } from "@/features/agents/lib/agentHistory";
import { useAgentTools } from "@/features/agents/hooks/useAgentTools";
import { useAgentModelSlots } from "@/features/agents/hooks/useAgentModelSlots";
import { AgentModelSection } from "@/features/agents/components/detail/AgentModelSection";
import { agentModelStatus } from "@/shared/lib/providers";
import { StatusChip } from "@/shared/ui/status-chip";
import { useExportAgent } from "@/features/agents/hooks/useExportAgent";
import { useResolvedAgent } from "@/features/agents/hooks/useResolvedAgent";
import {
  AGENTS_PATH,
  DETAIL_SECTIONS,
  agentEditPath,
  parseSection,
  type DetailSection,
} from "@/features/agents/lib/routes";

/** Navigation state a page may land here with — the builder's "created" notice. */
export type AgentPageState = { notice?: string } | null;

/**
 * `/agents/:agentId` — one agent: what it is, the tools it may use and which of
 * them ask first (live, per account), and what to do with it next: chat with
 * it, schedule it, and for your own agents edit or export it.
 *
 * The open section is `?section=`, so a link can open Tools or Approvals
 * directly — which is where a newly created agent lands.
 */
export default function AgentPage() {
  const { agentId = "" } = useParams();
  const { userId, userAgents, onChatWith, onSchedule, refreshCatalog } = useAgentsPage();
  const { mySkills, skills, pluginsPath } = useAgentsPage();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const { agent, resolving } = useResolvedAgent(agentId);
  const { exportAgent, exportingId } = useExportAgent(userId);

  const requested = parseSection<DetailSection>(
    searchParams.get("section"),
    DETAIL_SECTIONS,
    "overview",
  );
  const notice = (location.state as AgentPageState)?.notice ?? null;
  const setSection = useCallback(
    (next: DetailSection) =>
      // Replace, not push: switching tabs is not a step Back should retrace.
      // The state rides along so the "created" notice survives a tab switch.
      setSearchParams({ section: next }, { replace: true, state: location.state }),
    [setSearchParams, location.state],
  );

  const custom = agent?.kind === "custom";
  // Only deep agents have a per-agent tool model to load.
  const configurable = agent?.type === "deep agent";
  // Skills and Memory, like tools, are deep-agent concepts, and History exists
  // only for your own agents: any other agent asked for one opens on Overview.
  const section: DetailSection =
    ((requested === "memory" || requested === "skills") && !configurable) ||
    (requested === "history" && !custom)
      ? "overview"
      : requested;
  const tools = useAgentTools({ userId, agentId: agent?.id ?? null, enabled: configurable });
  // The model each slot runs on for this user (plan 47 §3.5), and whether the
  // agent can run at all: the Overview's Model section and the header's chip.
  const modelSlots = useAgentModelSlots(userId, agent?.id ?? null);
  const modelStatus = agentModelStatus(modelSlots.choice, modelSlots.providers, { platform: !custom });
  // Loaded once per page open: the Overview's Version row and the History tab
  // read the same list. A restore re-pulls the catalog (the header's name) and
  // the user's list (the cards' counts).
  const { refreshMyAgents } = userAgents;
  const onRestored = useCallback(async () => {
    await Promise.all([refreshCatalog(), refreshMyAgents()]);
  }, [refreshCatalog, refreshMyAgents]);
  const history = useAgentHistory({
    userId,
    agentId: agent?.id ?? "",
    enabled: custom,
    onRestored,
  });
  const latestVersion = currentVersion(history.versions)?.versionNo;
  const versionLabel = !custom
    ? null
    : latestVersion !== undefined
      ? String(latestVersion)
      : history.versions === null && !history.error
        ? "…"
        : "—";
  const summary = useMemo(() => {
    const mine = custom ? userAgents.myAgents.find((a) => a.id === agentId) : undefined;
    return mine
      ? {
          model: mine.model,
          toolCount: mine.toolCount,
          skillCount: mine.skillCount,
          subagentCount: mine.subagentCount,
        }
      : null;
  }, [custom, userAgents.myAgents, agentId]);

  // The Skills tab's count: the installed skills this agent uses, once loaded
  // (its tab loads them; the count stays off until then rather than read 0).
  const assigned = agent ? skills.selections[agent.id] : undefined;
  const skillCount = assigned
    ? mySkills.filter((skill) => assigned.includes(skill.name)).length
    : null;

  usePageTitle(agent?.name ?? "Agents");
  useEscapeTo(() => navigate(AGENTS_PATH));

  if (!agent) {
    if (resolving) {
      return (
        <div
          className="flex h-full items-center justify-center text-muted-foreground"
          aria-busy="true"
          aria-label="Loading agent"
        >
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
        </div>
      );
    }
    return <AgentNotFound onBack={() => navigate(AGENTS_PATH)} />;
  }

  const Icon = agent.icon ?? Bot;
  // The Tools and Approvals tabs scroll only their tool list (AgentDetail).
  const toolsFill = (section === "tools" || section === "approvals") && configurable;
  const exporting = exportingId === agent.id;

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        back={{ label: "Agents", onClick: () => navigate(AGENTS_PATH) }}
        icon={
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-muted/50 text-primary">
            <Icon size={19} aria-hidden />
          </span>
        }
        title={agent.name}
        badge={
          <span className="flex flex-wrap items-center gap-1.5">
            <KindBadge custom={custom} />
            {modelStatus ? (
              <button
                type="button"
                onClick={() => setSection("overview")}
                // Phones: the Model section right below says it; here it would squeeze the name.
                className="relative hidden rounded-full focus-ring after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] sm:inline-flex"
                aria-label={`${modelStatus.label}: open the model choice`}
              >
                <StatusChip tone="destructive" label={modelStatus.label} providerId={modelStatus.provider} />
              </button>
            ) : null}
          </span>
        }
        subtitle={agent.description || undefined}
        actions={
          <>
            <button type="button" onClick={() => onChatWith(agent.id)} className={PRIMARY_BUTTON}>
              <MessageSquarePlus className="h-4 w-4" aria-hidden /> Chat with it
            </button>
            <button type="button" onClick={() => onSchedule(agent.id)} className={SECONDARY_BUTTON}>
              <CalendarClock className="h-4 w-4" aria-hidden /> Schedule it
            </button>
            {custom ? (
              <>
                <button
                  type="button"
                  onClick={() => navigate(agentEditPath(agent.id))}
                  className={SECONDARY_BUTTON}
                >
                  <Pencil className="h-4 w-4" aria-hidden /> Edit
                </button>
                <button
                  type="button"
                  onClick={() => void exportAgent(agent)}
                  disabled={exporting}
                  aria-busy={exporting}
                  className={SECONDARY_BUTTON}
                >
                  {exporting ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  ) : (
                    <Download className="h-4 w-4" aria-hidden />
                  )}
                  Export
                </button>
              </>
            ) : null}
          </>
        }
      />

      {/* The Tools tab fills the height and scrolls only its tool list (the
          sources and the search stay put); every other tab scrolls the page. */}
      <div
        className={cn(
          "min-h-0 flex-1 px-4 sm:px-6",
          toolsFill ? "flex flex-col overflow-hidden" : "scrollbar-muted overflow-y-auto",
        )}
      >
        <div className={cn("mx-auto w-full max-w-5xl pt-2", toolsFill ? "flex min-h-0 flex-1 flex-col pb-2" : "pb-10")}>
          <AgentDetail
            agent={agent}
            mine={custom}
            configurable={configurable}
            tools={configurable ? tools.tools : []}
            loading={configurable && tools.loading}
            error={configurable ? tools.error : null}
            togglingKey={tools.togglingKey}
            onToggleTool={(row) => void tools.toggleTool(row)}
            onSetToolsEnabled={(busyKey, rows, on) => void tools.setToolsEnabled(busyKey, rows, on)}
            onToggleApproval={(row) => void tools.toggleApproval(row)}
            section={section}
            onSectionChange={setSection}
            notice={notice}
            summary={summary}
            skillCount={skillCount}
            pluginsHref={pluginsPath("mcp")}
            skills={
              section === "skills" ? (
                <AgentSkills
                  agentId={agent.id}
                  agentName={agent.name}
                  mySkills={mySkills}
                  assignments={skills}
                  pluginsHref={pluginsPath("skills")}
                  definitionSkillCount={summary?.skillCount ?? null}
                />
              ) : null
            }
            memory={
              section === "memory" ? (
                <AgentMemory userId={userId} agentId={agent.id} agentName={agent.name} />
              ) : null
            }
            versionLabel={versionLabel}
            model={
              section === "overview" ? (
                <AgentModelSection agentName={agent.name} platform={!custom} slots={modelSlots} />
              ) : null
            }
            history={
              section === "history" ? (
                <AgentHistory
                  history={history}
                  agentName={agent.name}
                  onEdit={() => navigate(agentEditPath(agent.id))}
                />
              ) : null
            }
          />
        </div>
      </div>
    </div>
  );
}
