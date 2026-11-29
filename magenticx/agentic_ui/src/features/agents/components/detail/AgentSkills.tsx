import { useEffect, useMemo } from "react";
import { Link } from "react-router-dom";
import { Lock, RotateCw, Sparkles } from "lucide-react";

import { cn, summarizeDescription } from "@/shared/lib/utils";
import type { AgentSkillAssignments, UserSkill } from "@/shared/lib/types";
import { PluginsIcon } from "@/shared/ui/plugins-icon";
import { Skeleton } from "@/shared/ui/skeleton";
import { usePlatformSkills, type PlatformSkillsState } from "@/shared/hooks/usePlatformSkills";
import { PRIMARY_BUTTON } from "@/features/agents/lib/styles";
import { SoftPanel, ToggleSwitch } from "@/shared/ui/surfaces";

/**
 * An agent's Skills tab (plan 39): which of your installed skills this agent
 * uses — one switch each — and the skills it always has, read-only.
 *
 * The switches are the old Settings "Agent skills" view, moved onto the agent
 * it configures, on the same assignment calls: optimistic, rolled back with a
 * toast on failure, applied from the agent's next conversation. Installing a
 * skill happens in Plugins → Skills; the empty state sends you there.
 *
 * Laid out like the Tools tab beside it: a tally strip, then the rows in one
 * bordered list, so the agent's page reads as one page.
 */
export function AgentSkills({
  agentId,
  agentName,
  mySkills,
  assignments,
  pluginsHref,
  definitionSkillCount = null,
}: {
  agentId: string;
  agentName: string;
  /** Your installed skills (the pool). */
  mySkills: UserSkill[];
  assignments: AgentSkillAssignments;
  /** Plugins → Skills, where skills are installed. */
  pluginsHref: string;
  /** Your own agent: how many skills its definition gives it (set by editing it). */
  definitionSkillCount?: number | null;
}) {
  const { ensureLoaded, selections, isLoading, isToggling, toggleSkill } = assignments;
  useEffect(() => {
    void ensureLoaded(agentId);
  }, [ensureLoaded, agentId]);

  const assigned = selections[agentId];
  const enabled = useMemo(() => new Set(assigned ?? []), [assigned]);
  // Not loaded yet (or loading): skeleton rows rather than every switch "off".
  const pending = assigned === undefined && isLoading(agentId);
  const onCount = mySkills.filter((skill) => enabled.has(skill.name)).length;
  const platform = usePlatformSkills();

  return (
    <div className="space-y-5">
      {mySkills.length === 0 ? (
        <SoftPanel className="px-6 py-10 text-center">
          <span className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <Sparkles size={18} aria-hidden />
          </span>
          <p className="text-sm font-semibold text-foreground">No skills installed yet</p>
          <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
            Skills are playbooks an agent loads when a task calls for one. Add some from the
            catalogue or write your own in Plugins, then switch them on for {agentName} here.
          </p>
          <Link to={pluginsHref} className={cn(PRIMARY_BUTTON, "mt-5")}>
            <PluginsIcon className="h-4 w-4" aria-hidden /> Browse skills in Plugins
          </Link>
        </SoftPanel>
      ) : (
        <section aria-label="Your skills" className="space-y-3">
          <SoftPanel className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
            <Sparkles size={16} className="shrink-0 text-primary" aria-hidden />
            <p className="min-w-0 flex-1 text-sm text-muted-foreground">
              <span className="font-medium tabular-nums text-foreground">
                {pending ? "Loading…" : `${onCount} of ${mySkills.length} skills on.`}
              </span>{" "}
              <span className="max-sm:hidden">A switch applies from the agent's next conversation.</span>
            </p>
          </SoftPanel>

          {pending ? (
            <div className="space-y-2" aria-busy="true" aria-label="Loading skills">
              {mySkills.slice(0, 4).map((skill) => (
                <Skeleton key={skill.name} className="h-14 rounded-xl" />
              ))}
            </div>
          ) : (
            <ul className="divide-y divide-border/40 overflow-hidden rounded-2xl border border-border/60 bg-background/50">
              {mySkills.map((skill) => {
                const on = enabled.has(skill.name);
                return (
                  <li key={skill.name} className="flex items-start gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span
                          className={cn(
                            "text-sm font-medium [overflow-wrap:anywhere]",
                            on ? "text-foreground" : "text-muted-foreground",
                          )}
                        >
                          {skill.name}
                        </span>
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-[11px]",
                            skill.type === "custom"
                              ? "bg-primary/15 text-primary"
                              : "bg-muted/60 text-muted-foreground",
                          )}
                        >
                          {skill.type === "custom" ? "Custom" : "Catalogue"}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                        {skill.description || "No description provided."}
                      </p>
                    </div>
                    <span className="mt-0.5 flex shrink-0">
                      <ToggleSwitch
                        size="sm"
                        checked={on}
                        disabled={isToggling(agentId, skill.name)}
                        onToggle={() => void toggleSkill(agentId, skill.name)}
                        label={`${on ? "Disable" : "Enable"} ${skill.name} for ${agentName}`}
                      />
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          <Link
            to={pluginsHref}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-lg px-1 text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 [@media(pointer:coarse)]:min-h-11"
          >
            <PluginsIcon className="h-3.5 w-3.5" aria-hidden /> Add more skills in Plugins
          </Link>
        </section>
      )}

      <BuiltInSkills platform={platform} definitionSkillCount={definitionSkillCount} />
    </div>
  );
}

/**
 * The skills the agent has without a switch: the platform's (on for every deep
 * agent) and, for your own agent, the ones its definition names.
 */
function BuiltInSkills({
  platform,
  definitionSkillCount,
}: {
  platform: PlatformSkillsState;
  definitionSkillCount: number | null;
}) {
  const fromDefinition =
    typeof definitionSkillCount === "number" && definitionSkillCount > 0 ? (
      <p className="px-1 text-xs leading-relaxed text-muted-foreground">
        Its definition also gives it {definitionSkillCount} skill
        {definitionSkillCount === 1 ? "" : "s"} — change those by editing the agent.
      </p>
    ) : null;

  // Platform skills switched off on this deployment: nothing to list.
  if (!platform.loading && !platform.error && platform.skills.length === 0) return fromDefinition;

  return (
    <section aria-label="Built-in skills" className="space-y-2">
      <p className="px-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        Built in
      </p>
      {platform.loading ? (
        <Skeleton className="h-14 rounded-xl" />
      ) : platform.error ? (
        <SoftPanel className="flex flex-wrap items-center gap-3 px-4 py-3">
          <p className="min-w-0 flex-1 text-sm text-muted-foreground">
            Could not load the built-in skills.
          </p>
          <button
            type="button"
            onClick={platform.retry}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-border/70 px-3 text-xs font-medium text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 [@media(pointer:coarse)]:min-h-11"
          >
            <RotateCw className="h-3.5 w-3.5" aria-hidden /> Try again
          </button>
        </SoftPanel>
      ) : (
        <ul className="divide-y divide-border/40 overflow-hidden rounded-2xl border border-border/60 bg-background/50">
          {platform.skills.map((skill) => (
            <li key={skill.name} className="flex items-start gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <span className="text-sm font-medium text-foreground">{skill.name}</span>
                {skill.description ? (
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                    {summarizeDescription(skill.description).summary}
                  </p>
                ) : null}
              </div>
              <span
                className="mt-0.5 inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
                title="Platform skills are part of every deep agent."
              >
                <Lock size={12} aria-hidden /> Always on
              </span>
            </li>
          ))}
        </ul>
      )}
      {fromDefinition}
    </section>
  );
}
