import { useCallback, useMemo } from "react";
import { motion, type Variants } from "framer-motion";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import PluginsPage from "@/features/plugins/components/PluginsPage";
import {
  TAB_PARAM,
  VIEW_PARAM,
  parsePluginsTab,
  parseSkillsView,
  skillsViewSlug,
} from "@/features/plugins/lib/routes";
import type { PluginsTab, SkillsSubView } from "@/shared/lib/types";

import { useChatWorkspaceContext } from "@/app/workspaceContext";
import { usePageEntrance } from "@/shared/hooks/usePageEntrance";

const EASE = [0.22, 1, 0.36, 1] as const;

// The same entrance and exit as Automations, Agents and Artifacts: over the
// chat, which holds still underneath, it rises and settles in, and sinks and
// fades out. Reduced motion: a plain fade.
const PAGE: Variants = {
  hidden: { opacity: 0, y: 18, scale: 0.985 },
  shown: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.42, ease: EASE } },
  exit: { opacity: 0, y: 12, scale: 0.99, transition: { duration: 0.26, ease: "easeIn" } },
};
const PAGE_FADE: Variants = {
  hidden: { opacity: 0 },
  shown: { opacity: 1, transition: { duration: 0.15 } },
  exit: { opacity: 0, transition: { duration: 0.12 } },
};

/**
 * The Plugins page for the "/plugins" route (plan 39): fills the shell's
 * content area (the sidebar stays) and slides in over the chat, like
 * AutomationsView. It wires routing — `?tab=` is the open tab and `?view=` the
 * Skills tab's inner page, each a new history entry so the browser's Back and
 * Forward move between them — and hands the page the shell's skill library,
 * the same state an agent's Skills tab reads.
 */

/** History state marking an inner page opened from the list, so "Back" can step back to it. */
type FromList = { pluginsFromList?: boolean } | null;
export default function PluginsView() {
  const ws = useChatWorkspaceContext();
  const {
    reduceMotion,
    userId,
    mySkills,
    loadingMySkills,
    mySkillDetails,
    loadingSkillDetail,
    ensureSkillDetail,
    handleAddRemoteSkill,
    handleCreateCustomSkill,
    handleRemoveSkillFromPool,
    refreshMySkills,
  } = ws;
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const tab = parsePluginsTab(searchParams.get(TAB_PARAM));
  const view = tab === "skills" ? parseSkillsView(searchParams.get(VIEW_PARAM)) : "list";

  // A tab is a page of its own: switching pushes, and leaves any inner page.
  const setTab = useCallback(
    (next: PluginsTab) =>
      setSearchParams((params) => {
        const out = new URLSearchParams(params);
        out.set(TAB_PARAM, next);
        out.delete(VIEW_PARAM);
        return out;
      }),
    [setSearchParams],
  );

  // An inner page belongs to Skills: the header opens it from either tab, so
  // opening one also leaves `?tab=mcp` (Skills is the bare path).
  const openView = useCallback(
    (next: Exclude<SkillsSubView, "list">) =>
      setSearchParams(
        (params) => {
          const out = new URLSearchParams(params);
          out.delete(TAB_PARAM);
          out.set(VIEW_PARAM, skillsViewSlug(next) ?? "");
          return out;
        },
        { state: { pluginsFromList: true } },
      ),
    [setSearchParams],
  );

  // The in-page Back is the browser's Back when the list is the entry before
  // this one; opened from a link or a refresh, it replaces the entry with the
  // list instead, so it never leaves the app.
  const backToList = useCallback(() => {
    if ((location.state as FromList)?.pluginsFromList) {
      navigate(-1);
      return;
    }
    setSearchParams(
      (params) => {
        const out = new URLSearchParams(params);
        out.delete(VIEW_PARAM);
        return out;
      },
      { replace: true },
    );
  }, [location.state, navigate, setSearchParams]);

  const skills = useMemo(
    () => ({
      mySkills,
      loadingMySkills,
      mySkillDetails,
      isMySkillDetailLoading: loadingSkillDetail,
      onLoadMySkillDetail: ensureSkillDetail,
      onAddRemoteSkillToPool: handleAddRemoteSkill,
      onCreateCustomSkill: handleCreateCustomSkill,
      onRemoveSkillFromPool: handleRemoveSkillFromPool,
      onRefreshMySkills: refreshMySkills,
      view,
      onOpenView: openView,
      onBackToList: backToList,
    }),
    [
      mySkills,
      loadingMySkills,
      mySkillDetails,
      loadingSkillDetail,
      ensureSkillDetail,
      handleAddRemoteSkill,
      handleCreateCustomSkill,
      handleRemoveSkillFromPool,
      refreshMySkills,
      view,
      openView,
      backToList,
    ],
  );

  const pageInitial = usePageEntrance();

  return (
    <motion.div
      // z-30, not z-50 — see AutomationsView: the mobile sidebar is a fixed
      // sibling at z-40/z-50 and must paint over this page.
      className="absolute inset-0 z-30 origin-top bg-background"
      variants={reduceMotion ? PAGE_FADE : PAGE}
      initial={pageInitial}
      animate="shown"
      exit="exit"
    >
      <PluginsPage tab={tab} onTabChange={setTab} userId={userId ?? null} skills={skills} />
    </motion.div>
  );
}
