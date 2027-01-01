/**
 * The conversation's side panel: what works on this conversation and what it
 * holds, beside the chat. It starts on a menu, or on the Schedule tab in a chat
 * that a schedule's run made; a row opens a tab, the "+" goes back to the menu
 * for another. Background tasks and the browser are named
 * already and say they are empty: the app has neither yet.
 *
 * Beside the chat it is docked (`useSideDock`: a labelled region, no scrim, no
 * focus trap); where the chat cannot share its room it is a sheet, from the
 * bottom on a phone. Its tabs stay as they were left while the conversation is
 * open; the parent keys it by conversation, or by schedule in its chats. Nothing is worked out while closed.
 *
 * The agent map and the full plan open from its tabs, in the centre
 * (`ComposerPanel`). They are drawn next to the panel, not inside it, so
 * Escape in them closes only them.
 *
 * The tab strip is ours: the app's `UnderlineTabs` picks among fixed views,
 * while these tabs are opened, closed and renamed by what they show.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { CalendarClock, Files, Globe, ListTodo, PanelsTopLeft, Plug, Plus, SquareTerminal, X } from "lucide-react";

import { useBackgroundTasksContext } from "@/features/inference";
import type { AgentMap } from "@/features/chat/lib/agentMap";
import { branchFiles, branchPages, branchTimelines, splitAgents, taskAgent, usedHere } from "@/features/chat/lib/conversationPanel";
import type { ConversationPlans } from "@/features/chat/lib/conversationPlans";
import { useMcpToolOriginOf } from "@/features/chat/lib/mcpToolOriginContext";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { focusSelf } from "@/shared/lib/focus-return";
import { useCitationSources } from "@/shared/lib/citations-context";
import { useSideDock } from "@/shared/lib/sideDock";
import type { MessageOut, RunTimeline } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { AgentsIcon } from "@/shared/ui/agents-icon";
import { Sheet, SheetContent, SheetTitle } from "@/shared/ui/sheet";
import { AgentMapPanel } from "../agent_map/AgentMapPanel";
import { PlanPanel } from "../plan/PlanPanel";
import { AgentsTab, AgentTab } from "./AgentsTab";
import { FilesTab, type FileActions } from "./FilesTab";
import { EmptyTab, SMALL_BUTTON } from "./PanelParts";
import { PagesTab, type PageActions } from "./PagesTab";
import { PlanTab } from "./PlanTab";
import { ScheduleTab, type PanelSchedule } from "./ScheduleTab";
import { UsedTab } from "./UsedTab";

/** Schedule is there only in a schedule's chat. */
const TAB_IDS = ["schedule", "agents", "tasks", "browser", "plan", "files", "pages", "used"] as const;
type TabId = (typeof TAB_IDS)[number];

const TAB_ICONS: Record<TabId, ComponentType<{ className?: string; strokeWidth?: string | number }>> = {
  schedule: CalendarClock,
  agents: AgentsIcon,
  tasks: SquareTerminal,
  browser: Globe,
  plan: ListTodo,
  files: Files,
  pages: PanelsTopLeft,
  used: Plug,
};

/**
 * Which tabs are open, which one shows (null: the menu), and the agent opened
 * in the Agents tab: by its place on the map (`agentId`), or by its task when
 * it was asked for from outside the panel, whose branch may be another one.
 */
type Tabs = { open: TabId[]; shown: TabId | null; agentId: string | null; taskId: string | null };
const NO_TABS: Tabs = { open: [], shown: null, agentId: null, taskId: null };
const SCHEDULE_TAB: Tabs = { ...NO_TABS, open: ["schedule"], shown: "schedule" };

/** A request to show the Agents tab: one background agent (its task), or the list. */
export type AgentReview = { taskId: string | null };

type ConversationPanelProps = {
  open: boolean;
  onClose: () => void;
  /** False when it opened by itself: the focus stays where the user has it. */
  takesFocus?: boolean;
  /** The schedule whose run made this conversation. */
  schedule?: PanelSchedule | null;
  /** Set to bring the Agents tab forward; `onReviewShown` clears it. */
  review: AgentReview | null;
  onReviewShown: () => void;
  agentMap: AgentMap;
  plans: ConversationPlans;
  /** The conversation's main agent. */
  agentName: string;
  /** The branch on screen. */
  messages: readonly MessageOut[];
  /** The answer being written, and its run's timeline. */
  liveMessageId: string | null;
  liveTimeline: RunTimeline | null;
  fileActions: FileActions;
  /** Opens and downloads the live pages; null while the conversation is not loaded. */
  pageActions: PageActions | null;
};

export function ConversationPanel({
  open,
  onClose,
  takesFocus = true,
  review,
  onReviewShown,
  ...content
}: ConversationPanelProps) {
  const { t } = useTranslation(["chat", "common"]);
  const isPhone = useIsMobile();
  const dock = useSideDock();
  const [tabs, setTabs] = useState<Tabs>(content.schedule ? SCHEDULE_TAB : NO_TABS);
  const [centre, setCentre] = useState<"agents" | "plan" | null>(null);
  const docked = dock?.canDock ?? false;

  // Before paint: the panel must not open on its menu first.
  useLayoutEffect(() => {
    if (!review) return;
    setTabs((current) => ({
      open: current.open.includes("agents") ? current.open : [...current.open, "agents"],
      shown: "agents",
      agentId: null,
      taskId: review.taskId,
    }));
    onReviewShown();
  }, [review, onReviewShown]);

  const body = (
    <PanelTabs
      {...content}
      tabs={tabs}
      onTabs={setTabs}
      onCentre={setCentre}
      // A sheet covers what a file opens in; a docked panel stands beside it.
      onLeave={docked ? () => undefined : onClose}
      onClose={docked ? null : onClose}
    />
  );

  return (
    <>
      {docked ? (
        open && dock?.host ? (
          createPortal(
            <DockedPanel onClose={onClose} takesFocus={takesFocus}>
              {body}
            </DockedPanel>,
            dock.host,
          )
        ) : null
      ) : (
        <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
          <SheetContent
            side={isPhone ? "bottom" : "right"}
            hideClose
            aria-describedby={undefined}
            onOpenAutoFocus={focusSelf}
            data-testid="conversation-panel"
            className={cn(
              "flex flex-col gap-0 border-border bg-card p-0 outline-none",
              isPhone ? "h-[85dvh] rounded-t-[1.6rem]" : "w-[26rem] max-w-[calc(100vw-2rem)] sm:max-w-[26rem]",
            )}
          >
            {isPhone ? <span className="mx-auto mt-2 block h-1 w-10 shrink-0 rounded-full bg-border" aria-hidden /> : null}
            <SheetTitle className="sr-only">{t("panel.title")}</SheetTitle>
            {body}
          </SheetContent>
        </Sheet>
      )}
      <AgentMapPanel
        open={centre === "agents"}
        onOpenChange={(next) => setCentre(next ? "agents" : null)}
        map={content.agentMap}
        agentName={content.agentName}
      />
      <PlanPanel
        open={centre === "plan"}
        onOpenChange={(next) => setCentre(next ? "plan" : null)}
        plans={content.plans}
        agentName={content.agentName}
      />
    </>
  );
}

/** Docked beside the chat: a region that takes the focus when the user opens it and hands it back when it closes. */
function DockedPanel({
  onClose,
  takesFocus,
  children,
}: {
  onClose: () => void;
  takesFocus: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation("chat");
  const ref = useRef<HTMLElement>(null);
  const takesFocusRef = useRef(takesFocus);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = ref.current;
    if (takesFocusRef.current) node?.focus({ preventScroll: true });
    return () => {
      if (node?.contains(document.activeElement) && previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-label={t("panel.title")}
      data-testid="conversation-panel"
      className="flex h-full min-h-0 flex-col bg-card outline-none"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.stopPropagation();
        onClose();
      }}
    >
      {children}
    </section>
  );
}

type PanelTabsProps = Omit<ConversationPanelProps, "open" | "onClose" | "takesFocus" | "review" | "onReviewShown"> & {
  tabs: Tabs;
  onTabs: (tabs: Tabs) => void;
  onCentre: (panel: "agents" | "plan") => void;
  onLeave: () => void;
  /** Closes the sheet; null where the header's button does it. */
  onClose: (() => void) | null;
};

function PanelTabs({
  schedule,
  agentMap,
  plans,
  agentName,
  messages,
  liveMessageId,
  liveTimeline,
  fileActions,
  pageActions,
  tabs,
  onTabs,
  onCentre,
  onLeave,
  onClose,
}: PanelTabsProps) {
  const { t } = useTranslation(["chat", "common"]);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const shownTabRef = useRef<HTMLSpanElement>(null);
  const originOf = useMcpToolOriginOf();
  const sources = useCitationSources();
  const taskTree = useBackgroundTasksContext()?.tree;
  const taskNodes = taskTree?.nodes;

  const { waiting, running, finished } = useMemo(() => splitAgents(agentMap), [agentMap]);
  const files = useMemo(() => branchFiles(messages), [messages]);
  const pages = useMemo(
    () => branchPages(messages, { messageId: liveMessageId, timeline: liveTimeline }),
    [messages, liveMessageId, liveTimeline],
  );
  const used = useMemo(
    () =>
      usedHere(
        branchTimelines(
          messages,
          { messageId: liveMessageId, timeline: liveTimeline },
          Object.values(taskNodes ?? {}).map((node) => node.timeline),
        ),
        sources,
        originOf,
      ),
    [messages, liveMessageId, liveTimeline, taskNodes, sources, originOf],
  );

  // An agent that left the branch (an edit, another branch) leaves the list in its place.
  // One asked for by its task stays: its work is the conversation's, whatever the branch.
  const asked = tabs.taskId;
  const agent =
    asked || tabs.agentId
      ? ([...waiting, ...running, ...finished].find(({ node }) =>
          asked ? node.taskId === asked : node.id === tabs.agentId,
        ) ?? (asked && taskTree ? taskAgent(taskTree, asked) : null))
      : null;

  const show = (id: TabId) =>
    onTabs({ ...tabs, open: tabs.open.includes(id) ? tabs.open : [...tabs.open, id], shown: id });
  const close = (id: TabId) => {
    const at = tabs.open.indexOf(id);
    const open = tabs.open.filter((tab) => tab !== id);
    onTabs({
      open,
      shown: tabs.shown === id ? (open[Math.min(at, open.length - 1)] ?? null) : tabs.shown,
      ...(id === "agents" ? { agentId: null, taskId: null } : { agentId: tabs.agentId, taskId: tabs.taskId }),
    });
  };
  const openAgent = (agentId: string | null) => {
    onTabs({ ...tabs, agentId, taskId: null });
    scrollerRef.current?.scrollTo?.({ top: 0 });
  };

  // An answered approval leads to the next one; after the last, back to the list.
  const openedRef = useRef<{ id: string; waits: boolean } | null>(null);
  const openedId = agent?.node.id ?? null;
  const openedWaits = agent?.node.status === "awaiting_approval";
  useEffect(() => {
    const before = openedRef.current;
    openedRef.current = openedId ? { id: openedId, waits: openedWaits } : null;
    if (before?.id === openedId && before?.waits && !openedWaits) openAgent(waiting[0]?.node.id ?? null);
  });

  const agents = waiting.length + running.length + finished.length;
  const fileCount = files.outputs.length + files.uploads.length;
  const usedCount = used.sites.length + used.connectors.length + used.memories.length;
  const meta: Record<TabId, string | number | null> = {
    schedule: null,
    agents: waiting.length
      ? t("panel.waitingCount", { count: waiting.length })
      : running.length ? t("panel.runningCount", { count: running.length }) : agents || null,
    tasks: null,
    browser: null,
    plan: plans.current
      ? t("panel.planCount", { completed: plans.current.completed, total: plans.current.total })
      : null,
    files: fileCount || null,
    pages: pages.length || null,
    used: usedCount || null,
  };
  const nameOf = (id: TabId) => (id === "agents" && agent ? agent.node.title : t(`panel.tab.${id}`));

  const shownName = tabs.shown ? nameOf(tabs.shown) : null;
  // The tab on show is always in view, however many are open beside it.
  useEffect(() => {
    if (shownName) shownTabRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [shownName]);

  const views: Record<TabId, () => ReactNode> = {
    schedule: () => (schedule ? <ScheduleTab schedule={schedule} onLeave={onLeave} /> : null),
    agents: () =>
      agent ? (
        <AgentTab
          key={agent.node.id}
          agent={agent}
          agentName={agentName}
          scrollerRef={scrollerRef}
          onBack={() => openAgent(null)}
          onOpenAgent={openAgent}
        />
      ) : (
        <AgentsTab
          waiting={waiting}
          running={running}
          finished={finished}
          onOpenAgent={openAgent}
          onOpenFlow={() => onCentre("agents")}
        />
      ),
    tasks: () => (
      <EmptyTab icon={SquareTerminal} title={t("panel.empty.tasks.title")} text={t("panel.empty.tasks.text")} />
    ),
    browser: () => (
      <EmptyTab icon={Globe} title={t("panel.empty.browser.title")} text={t("panel.empty.browser.text")} />
    ),
    plan: () => <PlanTab plan={plans.current} onOpenPlan={() => onCentre("plan")} />,
    files: () => (
      <FilesTab outputs={files.outputs} uploads={files.uploads} actions={fileActions} onLeave={onLeave} />
    ),
    pages: () => <PagesTab pages={pages} actions={pageActions} onLeave={onLeave} />,
    used: () => <UsedTab used={used} />,
  };

  return (
    <>
      {/* As tall as the chat's header, so their buttons sit on one line across the split. */}
      <div className="flex h-16 shrink-0 items-center gap-1 border-b border-border/60 px-2">
        {onClose && !tabs.open.length ? (
          <span aria-hidden className="px-2 text-sm font-medium">
            {t("panel.title")}
          </span>
        ) : null}
        <nav
          aria-label={t("panel.tabs")}
          // A mouse has only the vertical wheel: over the tabs it moves them sideways.
          onWheel={(event) => {
            if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY;
          }}
          // The app's scrollbar (styles/scrollbars.css) under the tabs once they do not
          // fit. Its 12px are always kept, and matched above, so the tabs stay level
          // with the buttons beside them.
          className="flex h-full min-w-0 items-center gap-1 overflow-x-scroll overscroll-x-contain pt-3"
        >
          {tabs.open.map((id) => {
            const Icon = TAB_ICONS[id];
            const shown = tabs.shown === id;
            return (
              <span
                key={id}
                ref={shown ? shownTabRef : undefined}
                className={cn(
                  "group/tab flex h-8 min-w-0 max-w-[12rem] shrink-0 items-center rounded-lg text-[13px] transition-colors",
                  shown
                    ? "bg-[hsl(var(--hover-surface))] text-foreground"
                    : "text-muted-foreground hover:bg-[hsl(var(--hover-surface))] hover:text-foreground",
                )}
              >
                <button
                  type="button"
                  onClick={() => show(id)}
                  aria-current={shown || undefined}
                  className="flex h-full min-w-0 items-center gap-2 rounded-lg pl-2.5 pr-1 focus-ring"
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{nameOf(id)}</span>
                </button>
                <button
                  type="button"
                  onClick={() => close(id)}
                  aria-label={t("panel.closeTab", { name: nameOf(id) })}
                  className={cn(SMALL_BUTTON, "mr-1")}
                >
                  <X className="h-3 w-3" aria-hidden />
                </button>
              </span>
            );
          })}
        </nav>
        {tabs.shown ? (
          <button
            type="button"
            onClick={() => onTabs({ ...tabs, shown: null })}
            aria-label={t("panel.openTab")}
            title={t("panel.openTab")}
            className={cn(SMALL_BUTTON, "h-8 w-8")}
          >
            <Plus className="h-4 w-4" aria-hidden />
          </button>
        ) : null}
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common:actions.close")}
            className={cn(SMALL_BUTTON, "ml-auto h-8 w-8")}
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        ) : null}
      </div>
      <div ref={scrollerRef} className="scrollbar-muted flex min-h-0 flex-1 flex-col overflow-y-auto p-2">
        {tabs.shown ? (
          <div key={tabs.shown} className="flex min-h-full flex-col motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150">
            {views[tabs.shown]()}
          </div>
        ) : (
          <ul className="mx-auto my-auto w-full max-w-[300px]">
            {TAB_IDS.filter((id) => id !== "schedule" || schedule).map((id) => {
              const Icon = TAB_ICONS[id];
              return (
                <li key={id}>
                  <button
                    type="button"
                    onClick={() => show(id)}
                    className="flex h-10 w-full items-center gap-3 rounded-lg px-3 text-sm text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring [@media(pointer:coarse)]:h-11"
                  >
                    <Icon className="h-4 w-4 text-muted-foreground" strokeWidth={1.8} />
                    <span className="flex-1 text-left">{t(`panel.tab.${id}`)}</span>
                    {meta[id] ? <span className="text-xs tabular-nums text-muted-foreground">{meta[id]}</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}
