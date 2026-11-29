import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

import type {
  CustomSkillCreatePayload,
  SkillsSubView,
  UserSkill,
  UserSkillDetail,
} from "@/shared/lib/types";
import { usePlatformSkills } from "@/shared/hooks/usePlatformSkills";
import { InfoCard } from "@/shared/ui/surfaces";
import SkillBuilder from "./skills_parts/SkillBuilder";
import SkillCatalogue from "./skills_parts/SkillCatalogue";
import SkillsLibrary from "./skills_parts/SkillsLibrary";
import SkillsSubviewHeader from "./skills_parts/SkillsSubviewHeader";

type SkillsTabProps = {
  mySkills?: UserSkill[];
  loadingMySkills?: boolean;
  mySkillDetails?: Record<string, UserSkillDetail>;
  isMySkillDetailLoading?: (skillName: string) => boolean;
  onLoadMySkillDetail?: (skillName: string) => Promise<void>;
  /** Resolves true when the skill landed in the pool. */
  onAddRemoteSkillToPool?: (sourceId: string, skillId: string) => Promise<boolean>;
  onCreateCustomSkill?: (payload: CustomSkillCreatePayload) => Promise<UserSkill | null>;
  onRemoveSkillFromPool?: (skillName: string) => Promise<void>;
  /** Re-read the pool from the server. Called on every tab entry. */
  onRefreshMySkills: () => Promise<void>;
  /** The open page: the list, or an inner page the route keeps in the URL (`?view=`). */
  view: SkillsSubView;
  /** Open an inner page (a new history entry, so the browser's Back returns). */
  onOpenView: (view: Exclude<SkillsSubView, "list">) => void;
  /** Back to the list: one step back in history when the list is the previous entry. */
  onBackToList: () => void;
};

const noDetailLoading = () => false;

/**
 * Plugins → Skills: your skill library (plan 39). It opens on the list — your
 * skills, the built-in ones folded below (SkillsLibrary) — and has two inner
 * pages the page header opens: the catalogue (search + Add) and the multi-file
 * builder. Which skills an agent uses is set on that agent's own Skills tab,
 * not here.
 */
export default function SkillsTab({
  mySkills,
  loadingMySkills = false,
  mySkillDetails,
  isMySkillDetailLoading,
  onLoadMySkillDetail,
  onAddRemoteSkillToPool,
  onCreateCustomSkill,
  onRemoveSkillFromPool,
  onRefreshMySkills,
  view,
  onOpenView,
  onBackToList,
}: SkillsTabProps) {
  const prefersReducedMotion = useReducedMotion();
  // Moving between the list and an inner page: a short slide with a fade.
  // Layout-shift duration per CLAUDE.md, exit at ~65% of enter, transform and
  // opacity only.
  const pageMotion = useMemo(
    () =>
      prefersReducedMotion
        ? {
            initial: { opacity: 0 },
            animate: { opacity: 1 },
            exit: { opacity: 0 },
            transition: { duration: 0.1 },
          }
        : {
            initial: { opacity: 0, x: 12 },
            animate: { opacity: 1, x: 0 },
            exit: { opacity: 0, x: -8, transition: { duration: 0.18, ease: "easeIn" as const } },
            transition: { duration: 0.28, ease: "easeOut" as const },
          },
    [prefersReducedMotion],
  );

  // The tab is mounted on entry and unmounted on leave, so this fires every
  // time it is opened. An agent can write to the pool between visits (the
  // `create_skill` tool), and nothing tells the client when it does — so the
  // list is re-read rather than trusted.
  useEffect(() => {
    void onRefreshMySkills();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A name to prefill the builder with (the catalogue's "Create 'x' as a
  // custom skill"); cleared on the list so the header's New skill starts blank.
  const [prefillName, setPrefillName] = useState("");
  useEffect(() => {
    if (view === "list") setPrefillName("");
  }, [view]);

  const createNamed = useCallback(
    (name: string) => {
      setPrefillName(name);
      onOpenView("create");
    },
    [onOpenView],
  );

  // The built-in skills (plan 44): read-only, the same for every user, read on
  // tab entry so the fold can show its count.
  const platform = usePlatformSkills();
  const pool = useMemo(() => mySkills ?? [], [mySkills]);

  return (
    <AnimatePresence mode="wait" initial={false}>
      {view === "list" ? (
        <motion.div key="skills-list" {...pageMotion}>
          <SkillsLibrary
            mySkills={pool}
            loading={loadingMySkills}
            details={mySkillDetails}
            isDetailLoading={isMySkillDetailLoading ?? noDetailLoading}
            onLoadDetail={onLoadMySkillDetail}
            onRemove={onRemoveSkillFromPool}
            platform={platform}
            onBrowseCatalogue={() => onOpenView("global")}
            onNewSkill={() => onOpenView("create")}
          />
        </motion.div>
      ) : null}

      {view === "global" ? (
        <motion.div key="skills-catalogue" className="space-y-5" {...pageMotion}>
          <SkillsSubviewHeader title="Add from the catalogue" onBack={onBackToList} />
          <SkillCatalogue
            mySkills={pool}
            onAdd={onAddRemoteSkillToPool}
            onCreateNamed={createNamed}
          />
        </motion.div>
      ) : null}

      {view === "create" ? (
        <motion.div key="skills-create" className="space-y-5" {...pageMotion}>
          <SkillsSubviewHeader title="New skill" onBack={onBackToList} />
          <InfoCard>
            <SkillBuilder
              mySkills={pool}
              initialName={prefillName}
              onCreate={onCreateCustomSkill ?? (async () => null)}
              onClose={onBackToList}
              prefersReducedMotion={prefersReducedMotion}
            />
          </InfoCard>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
