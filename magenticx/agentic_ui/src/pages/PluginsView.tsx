import { useCallback, useEffect, useMemo } from "react";
import { motion, type Variants } from "framer-motion";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";

import PluginsPage, { type PluginsSkills } from "@/features/plugins/components/PluginsPage";
import {
  PLUGINS_PATH,
  SKILL_BUILDER_VIEW,
  TAB_PARAM,
  VIEW_PARAM,
  legacyRedirect,
  mcpServerPath,
  parsePluginsTab,
  parseSkillsView,
  pluginsPath,
} from "@/features/plugins/lib/routes";
import type { PluginsTab } from "@/shared/lib/types";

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
 * The Plugins page for the "/plugins" and "/plugins/mcp/:serverId" routes
 * (plans 39 and 51): fills the shell's content area (the sidebar stays) and
 * slides in over the chat, like AutomationsView. It wires routing — `?tab=`
 * is the open tab, `?view=create` the skill builder, the path's server id an
 * MCP server's page, each a new history entry so the browser's Back and
 * Forward move between them; a link made before plan 51 is rewritten in
 * place — and hands the page the shell's skill library, the same state an
 * agent's Skills tab reads.
 */

/** History state of an inner page: which tab opened it, so its Back can step back there. */
type FromTab = { pluginsFrom?: PluginsTab } | null;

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
  const { serverId = null } = useParams<{ serverId?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const tab = parsePluginsTab(searchParams.get(TAB_PARAM));
  const view = serverId ? "list" : parseSkillsView(searchParams.get(VIEW_PARAM));
  const from = (location.state as FromTab)?.pluginsFrom ?? null;

  // A link made before plan 51 (`?tab=mcp`, `?view=catalogue`) lands where its content lives now.
  useEffect(() => {
    const next = legacyRedirect(searchParams);
    if (next) setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  // A tab is a page of its own: switching pushes, and leaves Browse's search behind.
  const setTab = useCallback(
    (next: PluginsTab) => navigate(pluginsPath(next)),
    [navigate],
  );

  const openServer = useCallback(
    (id: string) => navigate(mcpServerPath(id), { state: { pluginsFrom: tab } }),
    [navigate, tab],
  );

  const openBuilder = useCallback(
    () => navigate(`${PLUGINS_PATH}?${VIEW_PARAM}=${SKILL_BUILDER_VIEW}`, { state: { pluginsFrom: tab } }),
    [navigate, tab],
  );

  // An inner page's Back is the browser's Back when the page that opened it
  // is the entry before; opened from a link or a refresh, it replaces the
  // entry with Plugins instead, so it never leaves the app.
  const back = useCallback(() => {
    if (from) {
      navigate(-1);
      return;
    }
    navigate(PLUGINS_PATH, { replace: true });
  }, [from, navigate]);

  const skills = useMemo<PluginsSkills>(
    () => ({
      mySkills: mySkills ?? [],
      loading: loadingMySkills,
      details: mySkillDetails,
      isDetailLoading: loadingSkillDetail,
      onLoadDetail: ensureSkillDetail,
      onRemove: handleRemoveSkillFromPool,
      onAddRemoteSkillToPool: handleAddRemoteSkill,
      onCreateCustomSkill: handleCreateCustomSkill,
      onRefreshMySkills: refreshMySkills,
    }),
    [
      mySkills,
      loadingMySkills,
      mySkillDetails,
      loadingSkillDetail,
      ensureSkillDetail,
      handleRemoveSkillFromPool,
      handleAddRemoteSkill,
      handleCreateCustomSkill,
      refreshMySkills,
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
      <PluginsPage
        tab={tab}
        onTabChange={setTab}
        view={view}
        serverId={serverId}
        from={from}
        onOpenServer={openServer}
        onOpenBuilder={openBuilder}
        onBack={back}
        userId={userId ?? null}
        skills={skills}
      />
    </motion.div>
  );
}
