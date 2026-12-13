import { useEffect, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { RotateCw, Search } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { InfoCard } from "@/shared/ui/surfaces";
import type { Agent, AgentSkillAssignments } from "@/shared/lib/types";
import type { SkillPageState } from "@/features/plugins/hooks/useSkillPage";
import { SkillAside } from "./skills_parts/SkillAside";
import { SkillHero } from "./skills_parts/SkillHero";
import { SkillInside } from "./skills_parts/SkillInside";

/** Save SKILL.md as a file, named after the skill. */
const downloadSkill = (name: string, content: string) => {
  const url = URL.createObjectURL(new Blob([content], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name}-SKILL.md`;
  link.click();
  URL.revokeObjectURL(url);
};

/**
 * One skill's page (`/plugins/skill/:skillId`, plan 51), opened from a Browse
 * row or an Installed row, in the MCP server page's frame: who it is and the
 * one thing to do, what it does and when the agent loads it, what is inside
 * its folder, and beside them its details, a switch per agent, what keeps it
 * safe and Remove. A catalogue skill not added yet shows the same page with
 * Add in place of the switches.
 */
export default function SkillPage({
  page,
  agents,
  assignments,
  onAdd,
  onRemove,
  onBack,
}: {
  page: SkillPageState;
  /** The agents that take skills (deep agents). */
  agents: readonly Agent[];
  assignments: AgentSkillAssignments;
  /** Resolves true when the skill landed in the list. */
  onAdd?: (sourceId: string, skillId: string) => Promise<boolean>;
  onRemove?: (skillName: string) => Promise<void>;
  onBack: () => void;
}) {
  const reduceMotion = useReducedMotion() ?? false;
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState(false);
  const { model, content, files } = page;
  const added = model?.added ?? false;

  // The switches read each agent's assignments, loaded once per agent.
  const { ensureLoaded } = assignments;
  useEffect(() => {
    if (!added) return;
    for (const agent of agents) void ensureLoaded(agent.id);
  }, [added, agents, ensureLoaded]);

  if (!model) {
    if (page.error) {
      return (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-[1.4rem] border border-border/70 px-5 py-5 text-sm">
          {page.error}
          <Button type="button" size="sm" variant="outline" onClick={page.retry} className="h-8 gap-1.5 rounded-full px-3 text-xs">
            <RotateCw aria-hidden />
            Try again
          </Button>
        </div>
      );
    }
    if (page.missing) {
      return (
        <div className="rounded-[1.4rem] border border-dashed border-border/70 px-6 py-14 text-center">
          <p className="text-sm font-semibold text-foreground">This skill isn&apos;t here</p>
          <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted-foreground">
            It isn&apos;t one of your skills. It may have been removed.
          </p>
          <Button type="button" onClick={onBack} className="mt-4 h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold">
            <Search aria-hidden />
            Back to Plugins
          </Button>
        </div>
      );
    }
    return (
      <div aria-busy="true" aria-label="Loading the skill" className="space-y-4">
        <div className="h-14 w-14 animate-pulse rounded-2xl bg-muted" />
        <div className="h-4 w-48 animate-pulse rounded bg-muted" />
        <div className="h-3 w-72 animate-pulse rounded bg-muted/70" />
      </div>
    );
  }

  const add = async () => {
    if (!onAdd || !model.sourceId) return;
    setAdding(true);
    try {
      await onAdd(model.sourceId, model.name);
    } finally {
      setAdding(false);
    }
  };

  return (
    <div className="space-y-8">
      <SkillHero
        model={model}
        adding={adding}
        canDownload={content !== null}
        onAdd={onAdd && model.sourceId ? () => void add() : undefined}
        onDownload={() => {
          if (content !== null) downloadSkill(model.name, content);
        }}
        onRemove={onRemove ? () => setRemoving(true) : undefined}
      />

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-8">
          <InfoCard title="Overview" className="[&>div:last-child]:mt-3">
            <div className="space-y-4 text-[14px] leading-relaxed text-foreground/90">
              <p>{model.description || "No description."}</p>
              <div>
                <p className="text-[12px] font-medium uppercase tracking-wide text-muted-foreground">
                  When the agent uses it
                </p>
                <p className="mt-1 text-muted-foreground">
                  An agent it is on sees this description and loads the whole skill only when a task matches it.
                </p>
              </div>
            </div>
          </InfoCard>
          <SkillInside content={content} files={files} reduceMotion={reduceMotion} />
        </div>
        <SkillAside
          model={model}
          files={files}
          agents={agents}
          assignments={assignments}
          onRemove={onRemove ? () => setRemoving(true) : undefined}
        />
      </div>

      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={`Remove ${model.name}?`}
        description="It comes off every agent that uses it."
        confirmLabel="Remove"
        onConfirm={async () => {
          if (!onRemove) return;
          await onRemove(model.name);
          onBack();
        }}
      />
    </div>
  );
}
