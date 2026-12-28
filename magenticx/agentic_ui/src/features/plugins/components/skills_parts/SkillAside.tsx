import { FileLock2, GitCommitHorizontal, Lock, ShieldCheck, SquareTerminal } from "lucide-react";
import { useTranslation } from "react-i18next";

import { DangerButton, InfoCard } from "@/shared/ui/surfaces";
import { cn } from "@/shared/lib/utils";
import type { Agent, AgentSkillAssignments, SkillFile } from "@/shared/lib/types";
import { folderSize, shortVersion, type SkillPageModel } from "@/features/plugins/lib/skillPage";
import { AsideLine, AsideRows, SecurityRow } from "../server_parts/AsideRows";
import { SkillAgents } from "./SkillAgents";

/**
 * The side column of a skill's page (plan 51): its details (on how many
 * agents, source, pinned commit, licence, size), its agents (`SkillAgents`:
 * a switch each, on the same assignment calls as each agent's Skills tab,
 * optimistic and rolled back with a toast on failure), what keeps it safe,
 * and Remove. A skill that ships with the app is on for every agent, so it
 * has no switches.
 */
export function SkillAside({
  model,
  files,
  agents,
  assignments,
  onRemove,
}: {
  model: SkillPageModel;
  files: SkillFile[] | null;
  /** The agents that take skills (deep agents). */
  agents: readonly Agent[];
  assignments: AgentSkillAssignments;
  onRemove?: () => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const { selections, isLoading, isToggling, toggleSkill } = assignments;
  const onAgent = (agentId: string) => Boolean(selections[agentId]?.includes(model.name));
  const enabledOn = model.builtIn ? agents.length : model.added ? agents.filter((agent) => onAgent(agent.id)).length : 0;

  return (
    <aside className="min-w-0 space-y-6">
      <InfoCard title={t("skillAside.details")} className="[&>div:last-child]:mt-3">
        <AsideRows>
          <AsideLine label={t("skillAside.enabledOn")}>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden
                className={cn("h-1.5 w-1.5 rounded-full", enabledOn ? "bg-success" : "bg-muted-foreground/40")}
              />
              {model.builtIn ? t("builtIn.alwaysOn") : enabledOn ? t("skillAside.agentsOn", { on: enabledOn, count: agents.length }) : t("agents.none")}
            </span>
          </AsideLine>
          <AsideLine label={t("skillAside.source")}>{model.custom ? t("skillAside.custom") : (model.sourceLabel ?? t("skillAside.catalogue"))}</AsideLine>
          {model.commit ? (
            <AsideLine label={t("skillAside.pinnedCommit")} mono>
              {shortVersion(model.commit)}
            </AsideLine>
          ) : null}
          {model.licence ? <AsideLine label={t("skillAside.licence")}>{model.licence}</AsideLine> : null}
          {files ? <AsideLine label={t("skillAside.size")}>{folderSize(files)}</AsideLine> : null}
        </AsideRows>
      </InfoCard>

      {model.builtIn ? null : <SkillAgents
        skillName={model.name}
        added={model.added}
        agents={agents}
        loading={agents.some((agent) => selections[agent.id] === undefined)}
        isOn={onAgent}
        isBusy={(agentId) =>
          selections[agentId] === undefined || isLoading(agentId) || isToggling(agentId, model.name)
        }
        onToggle={(agentId) => void toggleSkill(agentId, model.name)}
      />}

      <InfoCard title={t("aside.security")} className="[&>div:last-child]:mt-3">
        <AsideRows>
          {model.custom ? (
            <>
              <SecurityRow icon={Lock} title={t("skillAside.onlyYou")} text={t("skillAside.onlyYouText")} />
              <SecurityRow icon={FileLock2} title={t("skillAside.stored")} text={t("skillAside.storedText")} />
            </>
          ) : (
            <>
              <SecurityRow
                icon={ShieldCheck}
                title={t("skillAside.verified")}
                text={t("skillAside.verifiedText")}
              />
              <SecurityRow
                icon={GitCommitHorizontal}
                title={t("skillAside.pinned")}
                text={t("skillAside.pinnedText")}
              />
            </>
          )}
          <SecurityRow
            icon={SquareTerminal}
            title={t("skillAside.sandbox")}
            text={t("skillAside.sandboxText")}
          />
        </AsideRows>
      </InfoCard>

      {model.added && onRemove ? (
        <InfoCard
          title={t("common:actions.remove")}
          description={t(model.custom ? "skillAside.removeCustom" : "skillAside.remove", { name: model.name })}
          className="[&>div:last-child]:mt-3"
        >
          <DangerButton onClick={onRemove}>{t("aside.removeNamed", { name: model.name })}</DangerButton>
        </InfoCard>
      ) : null}
    </aside>
  );
}
