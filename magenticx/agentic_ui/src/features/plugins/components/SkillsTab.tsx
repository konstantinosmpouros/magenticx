import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  Check,
  ChevronDown,
  FilePlus,
  Library,
  Loader2,
  Lock,
  Plus,
  RotateCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { cn, skillMatchesTokens, tokenizeSkillQuery } from "@/shared/lib/utils";
import { CATALOG_BROWSE_LIMIT, CATALOG_RESULT_LIMIT } from "@/shared/lib/consts";
import type {
  CatalogueSkill,
  CustomSkillCreatePayload,
  SkillsSubView,
  UserSkill,
  UserSkillDetail,
} from "@/shared/lib/types";
import { usePlatformSkills } from "@/shared/hooks/usePlatformSkills";
import { useCatalogueSearch } from "@/features/plugins/hooks/useCatalogueSearch";
import { InfoCard, SoftPanel } from "@/shared/ui/surfaces";
import PlatformSkillsView from "./skills_parts/PlatformSkillsView";
import SkillBuilder from "./skills_parts/SkillBuilder";
import SkillFilesViewer from "./skills_parts/SkillFilesViewer";
import SkillHubRow from "./skills_parts/SkillHubRow";
import SkillProvenance from "./skills_parts/SkillProvenance";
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
  /** The open inner page; the route keeps it in the URL (`?view=`). */
  view: SkillsSubView;
  /** Open an inner page (a new history entry, so the browser's Back returns). */
  onOpenView: (view: Exclude<SkillsSubView, "hub">) => void;
  /** Back to the hub: one step back in history when the hub is the previous entry. */
  onBackToHub: () => void;
};

// A catalogue result is identified by its source as well as its id: two sources
// can publish a skill with the same name.
const catalogKey = (skill: Pick<CatalogueSkill, "sourceId" | "skillId">) =>
  `${skill.sourceId}/${skill.skillId}`;

/**
 * Plugins → Skills: your skill library (plan 39, moved from Settings →
 * Workspace → Skills with its look kept). A hub of rows leads to the platform
 * skills (read-only), the catalogue (search + Add), your pool (read, remove)
 * and the multi-file builder. Which skills an agent uses is set on that agent's
 * own Skills tab, not here.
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
  view: skillsView,
  onOpenView,
  onBackToHub,
}: SkillsTabProps) {
  const prefersReducedMotion = useReducedMotion();
  // Sub-view transitions in the Skills tab — slide-in from the side with a
  // touch of fade. Layout-shift duration (300ms) per CLAUDE.md, exit at
  // 65% of enter so dismissals feel responsive, transform+opacity only.
  const skillsViewMotionProps = useMemo(() => {
    if (prefersReducedMotion) {
      return {
        initial: { opacity: 0 },
        animate: { opacity: 1 },
        exit: { opacity: 0 },
        transition: { duration: 0.1 },
      };
    }
    return {
      initial: { opacity: 0, x: 16 },
      animate: { opacity: 1, x: 0 },
      exit: { opacity: 0, x: -12 },
      transition: { duration: 0.3, ease: "easeOut" as const },
    };
  }, [prefersReducedMotion]);
  // The tab is mounted on entry and unmounted on leave, so this fires every
  // time it is opened. An agent can write to the pool between visits (the
  // `create_skill` tool), and nothing tells the client when it does — so the
  // list is re-read rather than trusted.
  useEffect(() => {
    void onRefreshMySkills();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Per-card entrance for skill lists — staggered fade+rise on enter,
  // faster ease-in fade on exit. Transform+opacity only; stagger is capped
  // so a long list doesn't drip in for seconds.
  const skillCardMotion = useCallback(
    (index: number) => {
      if (prefersReducedMotion) {
        return {
          initial: { opacity: 0 },
          animate: { opacity: 1 },
          exit: { opacity: 0 },
          transition: { duration: 0.1 },
        };
      }
      return {
        initial: { opacity: 0, y: 8 },
        animate: {
          opacity: 1,
          y: 0,
          transition: {
            duration: 0.22,
            ease: "easeOut" as const,
            delay: Math.min(index, 8) * 0.035,
          },
        },
        exit: { opacity: 0, y: -6, transition: { duration: 0.14, ease: "easeIn" as const } },
      };
    },
    [prefersReducedMotion],
  );

  // Two independent, clearly-scoped queries: ``registrySearch`` filters the
  // user's own pool; ``catalogSearch`` drives the "add from catalog" search.
  // Splitting them is the fix for the old single-box layout that merged the
  // pool and catalog results into one confusing list.
  const [registrySearch, setRegistrySearch] = useState("");
  const [catalogSearch, setCatalogSearch] = useState("");
  // Per-skill in-flight state for the catalog "+ Add" button so each card
  // can show its own spinner and guard against double-adds.
  const [addingSkills, setAddingSkills] = useState<Record<string, boolean>>({});
  // Optional name to prefill the create-skill builder (e.g. when the user
  // clicks "Create 'x' as a custom skill" from the catalog empty state). The
  // builder owns the rest of its form state internally.
  const [addPrefillName, setAddPrefillName] = useState("");
  // Pool-card expansion (My skills view) — separate from the global-catalog
  // expansion state so the two lists track independently.
  const [expandedPoolSkills, setExpandedPoolSkills] = useState<Record<string, boolean>>({});

  // Each inner page names itself above its content, with the way back to the
  // hub; the hub itself sits under the page's own heading.
  const SUBVIEW_HEADERS: Partial<Record<SkillsSubView, { title: string; description: string }>> = {
    platform: {
      title: "Platform skills",
      description:
        "Built into mAgenticX and always on for every deep agent. Open one to read its SKILL.md.",
    },
    mine: {
      title: "Your skills",
      description:
        "Every skill in your pool. Remove one to take it back out, or open it to read what it does.",
    },
    global: {
      title: "Add from the catalogue",
      description:
        "Search skills from trusted public sources. Each one is pinned to the version you add and checked before it's stored.",
    },
    create: {
      title: "New custom skill",
      description:
        "Author a private skill — a SKILL.md playbook plus any scripts or reference files. Switch it on for an agent from that agent's Skills tab once it's saved.",
    },
  };
  const subviewHeader = SUBVIEW_HEADERS[skillsView];
  const backToHub = onBackToHub;
  const header = subviewHeader ? (
    <SkillsSubviewHeader
      title={subviewHeader.title}
      description={subviewHeader.description}
      onBack={backToHub}
    />
  ) : null;

  const openAddView = useCallback((prefillName?: string) => {
    setAddPrefillName(typeof prefillName === "string" ? prefillName : "");
    onOpenView("create");
  }, [onOpenView]);

  const cancelAddView = useCallback(() => {
    setAddPrefillName("");
    onBackToHub();
  }, [onBackToHub]);

  const togglePoolSkill = useCallback(
    (skillName: string) => {
      setExpandedPoolSkills((prev) => {
        const willBeOpen = !prev[skillName];
        if (willBeOpen) {
          void onLoadMySkillDetail?.(skillName);
        }
        return { ...prev, [skillName]: !prev[skillName] };
      });
    },
    [onLoadMySkillDetail],
  );

  const handleAddFromCatalog = useCallback(
    async (skill: CatalogueSkill) => {
      const key = catalogKey(skill);
      if (!onAddRemoteSkillToPool || addingSkills[key]) return;
      setAddingSkills((prev) => ({ ...prev, [key]: true }));
      try {
        await onAddRemoteSkillToPool(skill.sourceId, skill.skillId);
      } finally {
        setAddingSkills((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    },
    [onAddRemoteSkillToPool, addingSkills],
  );

  // Registry filter — narrows the user's own pool. Cheap, runs on every
  // keystroke (the pool is small).
  const registryTokens = useMemo(() => tokenizeSkillQuery(registrySearch), [registrySearch]);
  const filteredRegistry = useMemo(() => {
    const pool = mySkills ?? [];
    if (registryTokens.length === 0) return pool;
    return pool.filter((s) => skillMatchesTokens(s, registryTokens));
  }, [mySkills, registryTokens]);

  // The catalogue is a server-side search (plan 30): with a query → ranked
  // matches; without → an alphabetical browse slice so the view is a useful
  // starting point, never blank. Names already in the pool are shown, not
  // hidden, with the Add disabled — hiding them would make counts lie.
  const hasCatalogQuery = catalogSearch.trim().length > 0;
  const catalog = useCatalogueSearch(
    catalogSearch,
    hasCatalogQuery ? CATALOG_RESULT_LIMIT : CATALOG_BROWSE_LIMIT,
  );
  const myPoolNames = useMemo(() => new Set((mySkills ?? []).map((s) => s.name)), [mySkills]);
  const catalogTruncated = Math.max(0, catalog.total - catalog.results.length);

  // The platform skills (plan 44): read-only, the same for every user. Loaded
  // on tab entry so the hub row can show its count before the view is opened.
  const platform = usePlatformSkills();
  const platformMeta = platform.error
    ? "unavailable"
    : platform.loading
      ? "loading…"
      : platform.skills.length === 0
        ? "off"
        : `${platform.skills.length} always on`;

  return (
    <div className="space-y-6 animate-fade-in">
      <AnimatePresence mode="wait" initial={false}>
        {skillsView === "hub" ? (
          <motion.div key="skills-hub" className="space-y-3" {...skillsViewMotionProps}>
            <SkillHubRow
              index={0}
              reduceMotion={Boolean(prefersReducedMotion)}
              icon={<Lock className="h-5 w-5" aria-hidden />}
              title="Platform skills"
              subtitle="Built in · Word, Excel, PowerPoint, PDF"
              meta={platformMeta}
              actionLabel="View"
              onClick={() => onOpenView("platform")}
            />
            <SkillHubRow
              index={1}
              reduceMotion={Boolean(prefersReducedMotion)}
              icon={<Library className="h-5 w-5" aria-hidden />}
              title="Skill catalogue"
              subtitle="Search skills from trusted sources"
              meta={
                !catalog.remoteEnabled
                  ? "unavailable"
                  : catalog.catalogueSize === null
                    ? "loading…"
                    : `${catalog.catalogueSize} skills`
              }
              actionLabel="Manage"
              onClick={() => onOpenView("global")}
            />
            <SkillHubRow
              index={2}
              reduceMotion={Boolean(prefersReducedMotion)}
              icon={<Sparkles className="h-5 w-5" aria-hidden />}
              title="My skills"
              subtitle="Your added + custom skills"
              meta={`${mySkills?.length ?? 0} in pool`}
              actionLabel="Manage"
              onClick={() => onOpenView("mine")}
            />
            <SkillHubRow
              index={3}
              reduceMotion={Boolean(prefersReducedMotion)}
              icon={<FilePlus className="h-5 w-5" aria-hidden />}
              title="Create a skill"
              subtitle="SKILL.md + scripts & assets"
              meta="multi-file"
              actionLabel="Create"
              onClick={() => openAddView()}
            />
            <p className="flex items-center gap-2 px-1 pt-2 text-xs text-muted-foreground">
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary/70" aria-hidden />
              Reusable playbooks your deep agents load when relevant — add or author them here, then
              switch them on per agent, on that agent&apos;s Skills tab.
            </p>
          </motion.div>
        ) : null}

        {skillsView === "platform" ? (
          <motion.div key="skills-platform" className="space-y-5" {...skillsViewMotionProps}>
            {header}
            <PlatformSkillsView
              platform={platform}
              cardMotion={skillCardMotion}
              prefersReducedMotion={prefersReducedMotion}
            />
          </motion.div>
        ) : null}

        {skillsView === "mine" ? (
          <motion.div key="skills-mine" className="space-y-5" {...skillsViewMotionProps}>
            {header}
            <InfoCard>
              <div className="flex flex-col gap-3">
                {(mySkills?.length ?? 0) > 6 ? (
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden
                    />
                    <input
                      type="search"
                      value={registrySearch}
                      onChange={(e) => setRegistrySearch(e.target.value)}
                      placeholder="Filter your skills…"
                      aria-label="Filter your skills"
                      className="w-full rounded-xl border border-border/60 bg-background/60 py-2 pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </div>
                ) : null}

                {loadingMySkills && (mySkills?.length ?? 0) === 0 ? (
                  <p className="text-sm text-muted-foreground">Loading your skills…</p>
                ) : null}

                {!loadingMySkills && (mySkills?.length ?? 0) === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Nothing here yet — add one from the Skill catalogue, or Create a skill.
                  </p>
                ) : null}

                <AnimatePresence initial={false}>
                  {filteredRegistry.map((skill, index) => {
                    const isExpanded = Boolean(expandedPoolSkills[skill.name]);
                    const detail = mySkillDetails?.[skill.name];
                    const loadingDetail = isMySkillDetailLoading?.(skill.name) ?? false;
                    return (
                      <motion.div key={skill.name} {...skillCardMotion(index)}>
                        <SoftPanel className="p-4">
                          <button
                            type="button"
                            onClick={() => togglePoolSkill(skill.name)}
                            className="flex w-full items-start justify-between gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                            aria-expanded={isExpanded}
                          >
                            <div className="flex flex-col gap-1 min-w-0">
                              <div className="flex items-center gap-2 min-w-0">
                                <p className="truncate text-sm font-semibold text-foreground">
                                  {skill.name}
                                </p>
                                <span
                                  className={cn(
                                    "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide",
                                    skill.type === "custom"
                                      ? "bg-primary/15 text-primary"
                                      : "bg-muted text-muted-foreground",
                                  )}
                                >
                                  {skill.type}
                                </span>
                                {skill.category ? (
                                  <span className="inline-flex shrink-0 items-center rounded-md border border-border/40 bg-background/50 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                    {skill.category}
                                  </span>
                                ) : null}
                              </div>
                              <p className="text-xs text-muted-foreground line-clamp-2">
                                {skill.description || "No description provided."}
                              </p>
                              {skill.provenance ? (
                                <SkillProvenance
                                  sourceLabel={skill.provenance.sourceLabel}
                                  commit={skill.provenance.commit}
                                  licence={skill.provenance.licence}
                                  upstreamUrl={skill.provenance.upstreamUrl}
                                />
                              ) : null}
                            </div>
                            <div className="flex items-center gap-1">
                              {onRemoveSkillFromPool ? (
                                <Tooltip delayDuration={200}>
                                  <TooltipTrigger asChild>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      aria-label={`Remove ${skill.name} from your pool`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void onRemoveSkillFromPool(skill.name);
                                      }}
                                      className="h-7 w-7 text-muted-foreground hover:bg-destructive/10 hover:text-destructive [@media(pointer:coarse)]:size-11"
                                    >
                                      <X className="h-3.5 w-3.5" />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent side="left">Remove from my pool</TooltipContent>
                                </Tooltip>
                              ) : null}
                              <ChevronDown
                                className={cn(
                                  "mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform",
                                  isExpanded && "rotate-180",
                                )}
                              />
                            </div>
                          </button>
                          {isExpanded ? (
                            <div className="mt-3">
                              {loadingDetail && !detail ? (
                                <p className="text-xs text-muted-foreground">Loading content…</p>
                              ) : detail ? (
                                <SkillFilesViewer
                                  files={detail.files ?? []}
                                  fallbackContent={detail.content}
                                  prefersReducedMotion={prefersReducedMotion}
                                />
                              ) : (
                                <p className="text-xs text-muted-foreground">
                                  Could not load content.
                                </p>
                              )}
                            </div>
                          ) : null}
                        </SoftPanel>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>

                {registryTokens.length > 0 && filteredRegistry.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No skills in your pool match “{registrySearch.trim()}”.
                  </p>
                ) : null}
              </div>
            </InfoCard>
          </motion.div>
        ) : null}

        {skillsView === "global" ? (
          <motion.div key="skills-global" className="space-y-5" {...skillsViewMotionProps}>
            {header}
            <InfoCard>
              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden
                    />
                    <input
                      type="search"
                      value={catalogSearch}
                      onChange={(e) => setCatalogSearch(e.target.value)}
                      placeholder="Search skills to add…"
                      aria-label="Search the skill catalogue"
                      className="w-full rounded-xl border border-border/60 bg-background/60 py-2 pl-9 pr-9 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <AnimatePresence>
                      {catalogSearch ? (
                        <motion.button
                          type="button"
                          onClick={() => setCatalogSearch("")}
                          aria-label="Clear catalog search"
                          initial={
                            prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.8 }
                          }
                          animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }}
                          exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.8 }}
                          transition={{ duration: 0.15, ease: "easeOut" }}
                          className="absolute inset-y-0 right-2 my-auto flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <X className="h-3.5 w-3.5" />
                        </motion.button>
                      ) : null}
                    </AnimatePresence>
                  </div>
                  <span
                    className="shrink-0 rounded-full bg-muted/60 px-2.5 py-1 text-[11px] font-medium tabular-nums text-muted-foreground"
                    aria-live="polite"
                  >
                    {catalog.loading
                      ? "Searching…"
                      : hasCatalogQuery
                        ? `${catalog.total} result${catalog.total === 1 ? "" : "s"}`
                        : `${catalog.total} available`}
                  </span>
                </div>

                {!catalog.remoteEnabled ? (
                  <p className="rounded-[1.1rem] bg-muted/30 px-4 py-4 text-sm text-muted-foreground">
                    The skill catalogue is not enabled on this server. You can still create your
                    own skills.
                  </p>
                ) : catalog.error ? (
                  <div className="flex flex-col items-start gap-2 rounded-[1.1rem] bg-destructive/5 px-4 py-4">
                    <p className="text-sm text-foreground">Could not search the catalogue.</p>
                    <p className="text-xs text-muted-foreground">{catalog.error}</p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={catalog.retry}
                      className="h-8 gap-1.5 px-3 text-xs [@media(pointer:coarse)]:min-h-11"
                    >
                      <RotateCw className="h-3.5 w-3.5" aria-hidden />
                      Try again
                    </Button>
                  </div>
                ) : catalog.loading && catalog.results.length === 0 ? (
                  <div className="flex flex-col gap-3" aria-hidden>
                    {[0, 1, 2].map((row) => (
                      <SoftPanel key={row} className="p-3">
                        <div className="flex flex-col gap-2">
                          <div className="h-3.5 w-40 animate-pulse rounded bg-muted" />
                          <div className="h-3 w-full animate-pulse rounded bg-muted/70" />
                          <div className="h-3 w-2/3 animate-pulse rounded bg-muted/50" />
                        </div>
                      </SoftPanel>
                    ))}
                  </div>
                ) : hasCatalogQuery && catalog.results.length === 0 ? (
                  <div className="flex flex-col items-start gap-2 rounded-[1.1rem] bg-muted/30 px-4 py-4">
                    <p className="text-sm text-muted-foreground">
                      No catalogue skills match “{catalogSearch.trim()}”.
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => openAddView(catalogSearch.trim())}
                      className="h-8 gap-1.5 px-3 text-xs [@media(pointer:coarse)]:min-h-11"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden />
                      Create “{catalogSearch.trim()}” as a custom skill
                    </Button>
                  </div>
                ) : catalog.results.length === 0 ? (
                  <p className="rounded-[1.1rem] bg-muted/30 px-4 py-4 text-sm text-muted-foreground">
                    The catalogue is still being indexed. Check back in a few minutes.
                  </p>
                ) : (
                  <>
                    <AnimatePresence initial={false}>
                      {catalog.results.map((skill, index) => {
                        const key = catalogKey(skill);
                        const adding = Boolean(addingSkills[key]);
                        const inPool = myPoolNames.has(skill.skillId);
                        return (
                          <motion.div key={key} {...skillCardMotion(index)}>
                            <SoftPanel className="p-3">
                              <div className="flex items-start justify-between gap-3">
                                <div className="flex min-w-0 flex-col gap-1">
                                  <div className="flex min-w-0 items-center gap-2">
                                    <p className="truncate text-sm font-medium text-foreground">
                                      {skill.name}
                                    </p>
                                    {skill.category ? (
                                      <span className="inline-flex shrink-0 items-center rounded-md border border-border/40 bg-background/50 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                        {skill.category}
                                      </span>
                                    ) : null}
                                  </div>
                                  <p className="line-clamp-2 text-xs text-muted-foreground">
                                    {skill.description || "No description provided."}
                                  </p>
                                  <SkillProvenance
                                    sourceLabel={skill.sourceLabel}
                                    commit={skill.commit}
                                    licence={skill.licence}
                                    upstreamUrl={skill.upstreamUrl}
                                  />
                                </div>
                                {inPool ? (
                                  <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2.5 text-xs text-muted-foreground">
                                    <Check className="h-3.5 w-3.5" aria-hidden />
                                    In your skills
                                  </span>
                                ) : (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => void handleAddFromCatalog(skill)}
                                    disabled={!onAddRemoteSkillToPool || adding}
                                    aria-label={`Add ${skill.name} from ${skill.sourceLabel}`}
                                    className="h-7 shrink-0 gap-1 px-2.5 text-xs [@media(pointer:coarse)]:min-h-11"
                                  >
                                    {adding ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                                    ) : (
                                      <Plus className="h-3.5 w-3.5" aria-hidden />
                                    )}
                                    {adding ? "Adding…" : "Add"}
                                  </Button>
                                )}
                              </div>
                            </SoftPanel>
                          </motion.div>
                        );
                      })}
                    </AnimatePresence>
                    {catalogTruncated > 0 ? (
                      <p className="px-1 pt-1 text-[11px] text-muted-foreground">
                        {hasCatalogQuery
                          ? `+${catalogTruncated} more match${catalogTruncated === 1 ? "" : "es"}. Refine your search to narrow down.`
                          : `+${catalogTruncated} more in the catalogue. Search to find a specific skill.`}
                      </p>
                    ) : null}
                  </>
                )}
              </div>
            </InfoCard>
          </motion.div>
        ) : null}

        {skillsView === "create" ? (
          <motion.div key="skills-create" className="space-y-5" {...skillsViewMotionProps}>
            {header}
            <InfoCard>
              <SkillBuilder
                mySkills={mySkills ?? []}
                initialName={addPrefillName}
                onCreate={onCreateCustomSkill ?? (async () => null)}
                onClose={cancelAddView}
                prefersReducedMotion={prefersReducedMotion}
              />
            </InfoCard>
          </motion.div>
        ) : null}

      </AnimatePresence>
    </div>
  );
}
