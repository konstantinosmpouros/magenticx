import { useCallback, useMemo, useState } from "react";
import { Library, Plus, Search } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { skillMatchesTokens, tokenizeSkillQuery } from "@/shared/lib/utils";
import type { UserSkill, UserSkillDetail } from "@/shared/lib/types";
import type { PlatformSkillsState } from "@/shared/hooks/usePlatformSkills";
import { useRowMotion } from "@/features/plugins/hooks/useRowMotion";
import { PluginsList } from "../plugins_parts/PluginsList";
import BuiltInSkills from "./BuiltInSkills";
import SkillRow from "./SkillRow";

/**
 * The Skills tab's main page: your skills, straight away. A filter, the "Your
 * skills · N added" heading and one bordered list — a row per skill, the
 * built-in skills folded at its foot.
 *
 * Remove asks first (ConfirmDialog): it takes the skill off every agent that
 * uses it. The empty list offers the two ways to fill it; the first load shows
 * skeleton rows in the rows' own shape.
 */
export default function SkillsLibrary({
  mySkills,
  loading,
  details,
  isDetailLoading,
  onLoadDetail,
  onRemove,
  platform,
  onBrowseCatalogue,
  onNewSkill,
}: {
  mySkills: UserSkill[];
  loading: boolean;
  details: Record<string, UserSkillDetail> | undefined;
  isDetailLoading: (skillName: string) => boolean;
  onLoadDetail?: (skillName: string) => Promise<void>;
  onRemove?: (skillName: string) => Promise<void>;
  platform: PlatformSkillsState;
  onBrowseCatalogue: () => void;
  onNewSkill: () => void;
}) {
  const rowMotion = useRowMotion();
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [removing, setRemoving] = useState<string | null>(null);

  const tokens = useMemo(() => tokenizeSkillQuery(query), [query]);
  const shown = useMemo(
    () => (tokens.length === 0 ? mySkills : mySkills.filter((s) => skillMatchesTokens(s, tokens))),
    [mySkills, tokens],
  );

  const toggle = useCallback(
    (skillName: string) => {
      const willOpen = !expanded[skillName];
      if (willOpen) void onLoadDetail?.(skillName);
      setExpanded((prev) => ({ ...prev, [skillName]: willOpen }));
    },
    [expanded, onLoadDetail],
  );

  const firstLoad = loading && mySkills.length === 0;
  const empty = !loading && mySkills.length === 0;

  return (
    <div className="space-y-5">
      {mySkills.length > 0 ? (
        <label className="flex h-10 items-center gap-2 rounded-xl border border-border/70 bg-background px-3 transition-[border-color,box-shadow] focus-within:border-primary/55 focus-within:shadow-[0_0_0_3px_hsl(var(--primary)/0.12)]">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="sr-only">Filter your skills</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter your skills"
            className="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
      ) : null}

      <section aria-labelledby="your-skills-heading" className="space-y-2.5">
        <div className="flex items-center gap-2 px-1">
          <h2 id="your-skills-heading" className="text-sm font-semibold text-foreground">
            Your skills
          </h2>
          {!firstLoad ? (
            <span className="text-[13px] tabular-nums text-muted-foreground">
              {mySkills.length} added
            </span>
          ) : null}
          {/* On a phone the header keeps only New skill; Browse sits here. */}
          <Button
            type="button"
            variant="outline"
            onClick={onBrowseCatalogue}
            className="ml-auto h-10 rounded-full px-3 text-[13px] font-semibold sm:hidden"
          >
            Browse catalogue
          </Button>
        </div>

        <PluginsList label="Your skills">
          {firstLoad
            ? [0, 1, 2].map((row) => (
                <li key={row} className="space-y-2 px-5 py-4" aria-hidden>
                  <div className="h-3.5 w-40 animate-pulse rounded bg-muted" />
                  <div className="h-3 w-2/3 animate-pulse rounded bg-muted/70" />
                </li>
              ))
            : null}

          {empty ? (
            <li className="flex flex-col items-center gap-4 px-6 py-10 text-center">
              <p className="text-sm text-muted-foreground">No skills yet.</p>
              <div className="flex flex-wrap justify-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={onBrowseCatalogue}
                  className="h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold"
                >
                  <Library aria-hidden />
                  Browse catalogue
                </Button>
                <Button
                  type="button"
                  onClick={onNewSkill}
                  className="h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold"
                >
                  <Plus aria-hidden />
                  New skill
                </Button>
              </div>
            </li>
          ) : null}

          {shown.map((skill, index) => (
            <SkillRow
              key={skill.name}
              skill={skill}
              expanded={Boolean(expanded[skill.name])}
              detail={details?.[skill.name]}
              loadingDetail={isDetailLoading(skill.name)}
              onToggle={() => toggle(skill.name)}
              onRemove={onRemove ? () => setRemoving(skill.name) : undefined}
              motionProps={rowMotion(index)}
            />
          ))}

          {tokens.length > 0 && shown.length === 0 ? (
            <li className="px-5 py-7 text-center text-sm text-muted-foreground">
              No skills match “{query.trim()}”.
            </li>
          ) : null}

          <BuiltInSkills platform={platform} />
        </PluginsList>
      </section>

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title={`Remove ${removing ?? "skill"}?`}
        description="It comes off every agent that uses it."
        confirmLabel="Remove"
        onConfirm={async () => {
          if (removing && onRemove) await onRemove(removing);
        }}
      />
    </div>
  );
}
