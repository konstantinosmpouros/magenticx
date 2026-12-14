import { FileLock2, GitCommitHorizontal, Lock, ShieldCheck, SquareTerminal } from "lucide-react";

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
 * and Remove.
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
  const { selections, isLoading, isToggling, toggleSkill } = assignments;
  const onAgent = (agentId: string) => Boolean(selections[agentId]?.includes(model.name));
  const enabledOn = model.added ? agents.filter((agent) => onAgent(agent.id)).length : 0;

  return (
    <aside className="min-w-0 space-y-6">
      <InfoCard title="Details" className="[&>div:last-child]:mt-3">
        <AsideRows>
          <AsideLine label="Enabled on">
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden
                className={cn("h-1.5 w-1.5 rounded-full", enabledOn ? "bg-success" : "bg-muted-foreground/40")}
              />
              {enabledOn ? `${enabledOn} of ${agents.length} ${agents.length === 1 ? "agent" : "agents"}` : "Not on any agent"}
            </span>
          </AsideLine>
          <AsideLine label="Source">{model.custom ? "Custom" : (model.sourceLabel ?? "Catalogue")}</AsideLine>
          {model.commit ? (
            <AsideLine label="Pinned commit" mono>
              {shortVersion(model.commit)}
            </AsideLine>
          ) : null}
          {model.licence ? <AsideLine label="Licence">{model.licence}</AsideLine> : null}
          {files ? <AsideLine label="Size">{folderSize(files)}</AsideLine> : null}
        </AsideRows>
      </InfoCard>

      <SkillAgents
        skillName={model.name}
        added={model.added}
        agents={agents}
        loading={agents.some((agent) => selections[agent.id] === undefined)}
        isOn={onAgent}
        isBusy={(agentId) =>
          selections[agentId] === undefined || isLoading(agentId) || isToggling(agentId, model.name)
        }
        onToggle={(agentId) => void toggleSkill(agentId, model.name)}
      />

      <InfoCard title="Security" className="[&>div:last-child]:mt-3">
        <AsideRows>
          {model.custom ? (
            <>
              <SecurityRow icon={Lock} title="Only you" text="Visible to you and loaded only by your agents." />
              <SecurityRow icon={FileLock2} title="Stored in your account" text="Its files never leave your library." />
            </>
          ) : (
            <>
              <SecurityRow
                icon={ShieldCheck}
                title="Verified file by file"
                text="Downloaded from an allowlisted source and checked before it is stored."
              />
              <SecurityRow
                icon={GitCommitHorizontal}
                title="Pinned to one commit"
                text="An upstream change does not reach your agents unseen."
              />
            </>
          )}
          <SecurityRow
            icon={SquareTerminal}
            title="Scripts run in the sandbox"
            text="Anything the skill runs goes through a throwaway sandbox, never the server."
          />
        </AsideRows>
      </InfoCard>

      {model.added && onRemove ? (
        <InfoCard
          title="Remove"
          description={`Takes ${model.name} off every agent${model.custom ? " and deletes it" : ""}.`}
          className="[&>div:last-child]:mt-3"
        >
          <DangerButton onClick={onRemove}>Remove {model.name}</DangerButton>
        </InfoCard>
      ) : null}
    </aside>
  );
}
