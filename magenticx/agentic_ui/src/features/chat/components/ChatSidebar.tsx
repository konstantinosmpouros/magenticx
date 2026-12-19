import * as React from "react";
import {
  ArrowUpRight,
  ChevronRight,
  ChevronsUpDown,
  Cookie,
  FileText,
  HelpCircle,
  Keyboard,
  Languages,
  LifeBuoy,
  LogOut,
  MessageSquare,
  MoreHorizontal,
  Palette,
  PanelLeft,
  Search,
  Settings,
  Shapes,
  ShieldCheck,
  UserRound,
  Workflow,
} from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";

import type {
  AccountSummary,
  ConversationSummary,
  UserProfile,
  Workflow as WorkflowSummary,
} from "@/shared/lib/types";
import AccountMenu, { AccountMenuItems } from "@/features/auth/components/AccountMenu";
import { cn } from "@/shared/lib/utils";
import { PluginsIcon } from "@/shared/ui/plugins-icon";
import {
  Sidebar as SidebarRoot,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebar,
} from "@/shared/ui/sidebar";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/shared/ui/hover-card";
import { Skeleton } from "@/shared/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { NewChatIcon } from "@/shared/ui/new-chat-icon";
import { AgentsIcon } from "@/shared/ui/agents-icon";
import { BrandLogo } from "@/shared/ui/brand-logo";
import { INTERACTIVE_SURFACE, PRODUCT_NAME, uiLanguageInfo } from "@/shared/lib/consts";
import type { ContextTrigger, RenderContextTrigger } from "@/features/chat/components/ContextMeter";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";
import { useSidebarNavFit } from "@/features/chat/hooks/useSidebarNavFit";
import { useStableHandlers } from "@/shared/hooks/useStableHandlers";
import { useVirtualList } from "@/shared/hooks/useVirtualList";
import { loadSidebarSectionOpen, saveSidebarSectionOpen } from "@/shared/lib/sidebarStorage";
import { RADIX_MOTION } from "@/shared/lib/motion/panels";
import {
  rowMotion,
  sectionListMotion,
} from "@/features/chat/lib/sidebarMotion";
import {
  MotionMenuItem,
  SidebarListRow,
  SidebarListRowTitle,
} from "@/features/chat/components/SidebarListRow";
import { ConversationRow, type RowFocusHandoff } from "@/features/chat/components/ConversationRow";
import { SelectedIndicator } from "@/shared/ui/selected-indicator";

type ChatSidebarProps = {
  conversations: ConversationSummary[];
  currentConversationId: string | null;
  onSelectConversation: (conversation: ConversationSummary) => void;
  onDeleteConversation: (id: string, e?: React.MouseEvent) => void;
  onRenameConversation?: (id: string, newTitle: string) => Promise<void> | void;
  onArchiveConversation?: (id: string) => void;
  /** Pin an unpinned conversation, or unpin a pinned one. */
  onTogglePinConversation?: (conversation: ConversationSummary) => void;
  onReportConversation?: (id: string) => void;
  /** Warm a conversation's data when its row is hovered or focused (plan 45). */
  onPrefetchConversation?: (conversationId: string) => void;
  onLoadMore: () => void;
  isLoadingMore: boolean;
  isInitialLoading: boolean;
  hasMore: boolean;
  onTitleClick: () => void;
  onNewChat: () => void;
  onOpenSearch: () => void;
  /** Open the Automations page ("/automations"). */
  onOpenAutomations?: () => void;
  /** Automations with a live run: the badge on the Automations entry. */
  automationsRunningCount?: number;
  /** Open the Agents section ("/agents"). */
  onOpenAgents?: () => void;
  /** Open the Artifacts page ("/artifacts"): every file, across conversations. */
  onOpenArtifacts?: () => void;
  /** Open the Plugins page ("/plugins"): your skills, MCP servers and connectors. */
  onOpenPlugins?: () => void;
  /** The page open over the chat, if any — its menu entry is highlighted. */
  activePage?: SidebarPage | null;
  /** The user's workflows: one entry each in the Workflows section (hidden when there are none). */
  workflows?: WorkflowSummary[];
  /** The workflow whose view is open, if any — its entry is highlighted. */
  activeWorkflowId?: string | null;
  /** Open a workflow's view ("/workflows/:id"). */
  onOpenWorkflow?: (workflowId: string) => void;
  /** Open the settings panel, optionally on a specific section. */
  onOpenSettings: (tab?: string) => void;
  /** Open the small "Edit profile" dialog. */
  onEditProfile: () => void;
  /** Open the dedicated Keyboard Shortcuts panel. */
  onOpenShortcuts: () => void;
  /** Open the dedicated Help panel. */
  onOpenHelp: () => void;
  /** Open the small Language dialog (plan 54). */
  onOpenLanguage?: () => void;
  onLogout: () => void;
  userProfile: UserProfile | null;
  /** The open conversation's context gauge, above Get started, given
   *  the sidebar's row renderer so it reads like the other rows. Absent off
   *  the chat pages; renders nothing with no conversation. */
  contextControl?: ((renderTrigger: RenderContextTrigger) => React.ReactNode) | null;
  /** The Get started checklist, under the context row, just above the profile: one
   *  sidebar menu item the shell builds (features/onboarding). */
  getStarted?: React.ReactNode;
  /** Accounts this browser is signed in to. Empty ⇒ no switcher is shown,
   *  which is also what happens when the feature is disabled server-side. */
  accounts?: AccountSummary[];
  canAddAccount?: boolean;
  maxAccounts?: number;
  busyAccountId?: string | null;
  onSelectAccount?: (account: AccountSummary) => void;
  onAddAccount?: () => void;
  onLogoutAccount?: (account: AccountSummary) => void;
  onLogoutAllAccounts?: () => void;
  dismissFloatingUiSignal?: number;
  onFloatingUiStateChange?: (open: boolean) => void;
  sidebarInteractionHook: (args: { isCollapsed: boolean; toggleSidebar: () => void }) => {
    isLogoHovered: boolean;
    handleSidebarMouseEnter: () => void;
    handleSidebarMouseLeave: () => void;
    toggleCollapsedOnBlankArea: (event: React.MouseEvent) => void;
  };
};

const ConversationLoadingSkeleton = ({ count = 3 }: { count?: number }) => (
  <div className="space-y-2 pt-2" aria-hidden="true">
    {Array.from({ length: count }).map((_, index) => (
      <div key={`conversation-skeleton-${index}`} className="rounded-lg px-3 py-3">
        <div className="flex items-center gap-3">
          <Skeleton className="h-9 w-9 rounded-full" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3 w-full" />
          </div>
        </div>
      </div>
    ))}
  </div>
);

const pinnedTime = (conversation: ConversationSummary) =>
  conversation.pinnedAt ? new Date(conversation.pinnedAt).getTime() : 0;

/**
 * Above this many chats the Chats section is virtualized (plan 45, Phase 6):
 * only the rows near the viewport are in the DOM. Below it the list keeps its
 * full motion — the staggered entrance, the slide on reorder, the slide-out on
 * delete — which a virtualized list cannot have (its rows mount and unmount
 * with the scroll). Sixty rows is two screens of chats, a DOM the browser
 * handles easily; most users never cross it.
 */
const VIRTUALIZE_CHATS_AT = 60;
/** A chat row's height: `min-h-[2rem]` (44px on phones), no gap. Measured once rendered (a rename field is taller). */
const CHAT_ROW_ESTIMATE_PX = 32;
/** The Chats section's scroll box (SidebarSection's list). */
const CHATS_SCROLL_BOX = '[data-sidebar="chats-list"]';

/**
 * The Chats section's rows, virtualized: a `position: relative` list as tall
 * as every row, with only the window near the viewport rendered, each row
 * placed at its offset. The row being renamed and the row holding keyboard
 * focus stay rendered when scrolled away (useVirtualList), so neither loses
 * its field or its focus to a scroll.
 */
function VirtualChatRows({
  conversations,
  keepMountedId,
  renderRow,
}: {
  conversations: ConversationSummary[];
  keepMountedId: string | null;
  renderRow: (
    conversation: ConversationSummary,
    index: number,
    virtualOffset: number,
    measureRef: (element: Element | null) => void,
  ) => React.ReactNode;
}) {
  const keys = React.useMemo(() => conversations.map((conversation) => conversation.id), [conversations]);
  const keepMountedKeys = React.useMemo(() => [keepMountedId], [keepMountedId]);
  const { listRef, virtualItems, totalSize, scrollMargin, measureElement, onFocus } =
    useVirtualList<HTMLUListElement>({
      keys,
      estimateSize: CHAT_ROW_ESTIMATE_PX,
      scrollContainerSelector: CHATS_SCROLL_BOX,
      overscan: 10,
      keepMountedKeys,
    });
  return (
    <SidebarMenu
      ref={listRef}
      data-virtualized="true"
      className="relative !gap-0"
      style={{ height: totalSize }}
      onFocus={onFocus}
    >
      {virtualItems.map((item) =>
        renderRow(conversations[item.index], item.index, item.start - scrollMargin, measureElement),
      )}
    </SidebarMenu>
  );
}

// The top actions' icons grow a little on hover (the row is `group/nav`).
const NAV_ICON_MOTION =
  "transition-transform duration-300 ease-out motion-safe:[@media(hover:hover)]:group-hover/nav:scale-110";
// What the open rail adds beside the icons (labels, the chat list) fades in
// once the width transition is under way rather than being squeezed into the
// narrow rail; on collapse it goes at once, before the width closes. Labels are
// display:none while collapsed and the list unmounts, so this replays on every
// expand.
const RAIL_REVEAL = "motion-safe:animate-sidebar-reveal";
// Labels also never wrap: mid-animation the rail is narrower than "New chat".
const RAIL_LABEL = `whitespace-nowrap ${RAIL_REVEAL} group-data-[collapsible=icon]:hidden`;

/**
 * The context gauge's row, drawn like Search and the other rows: a constant
 * px-1.5 lead and the 36px icon (the ring with its percentage) keep it pinned
 * at the same x on the collapsed rail and the open sidebar; the icon grows a
 * little on hover; the open sidebar adds "Context" and the tokens. Hovering it
 * shows the gauge's glance in a hover card (which replaces the row's tooltip);
 * a click opens the panel, and the card stays shut while the panel is open.
 */
function ContextRow({ icon, title, detail, ariaLabel, busy, onOpen, glance }: ContextTrigger) {
  const [hovering, setHovering] = React.useState(false);
  return (
    <SidebarMenuItem className="mb-1">
      <HoverCard open={hovering && glance !== null} onOpenChange={setHovering} openDelay={300} closeDelay={100}>
        <HoverCardTrigger asChild>
          <SidebarMenuButton
            size="lg"
            onClick={() => {
              setHovering(false);
              onOpen();
            }}
            aria-label={ariaLabel}
            aria-busy={busy || undefined}
            aria-haspopup="dialog"
            className={`group/nav !flex !h-10 gap-1 items-center rounded-xl bg-transparent px-1.5 py-0 text-sm text-foreground/90 transition-colors [@media(hover:hover)]:${INTERACTIVE_SURFACE}`}
          >
            <span className={`flex shrink-0 ${NAV_ICON_MOTION}`}>{icon}</span>
            <span className={cn("flex min-w-0 flex-col leading-tight", RAIL_LABEL)}>
              <span className="truncate">{title}</span>
              <span className="truncate text-xs tabular-nums text-muted-foreground">{detail}</span>
            </span>
          </SidebarMenuButton>
        </HoverCardTrigger>
        <HoverCardContent side="right" align="end" sideOffset={10} className="w-64 rounded-xl p-3">
          {glance}
        </HoverCardContent>
      </HoverCard>
    </SidebarMenuItem>
  );
}

const renderContextRow: RenderContextTrigger = (trigger) => <ContextRow {...trigger} />;
/** The pages with an entry in the sidebar's top menu. */
type SidebarPage = "automations" | "agents" | "artifacts" | "plugins";

/** One entry of the sidebar's top menu (a row, or an item of its More menu). */
type SidebarNavItem = {
  key: string;
  /** The page it opens, for the active highlight; Search opens none. */
  page?: SidebarPage;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  onClick: () => void;
  /** The onboarding tour's anchor. */
  tour: string;
  /** A count badge on the icon (live automation runs). */
  badge?: number;
};

/** A top-menu row: constant px-1.5 lead and full width keep its icon pinned. */
const NAV_ROW = `group/nav relative !flex !h-9 gap-1 items-center !overflow-visible rounded-xl bg-transparent px-1.5 py-0 text-sm text-foreground/90 transition-colors [@media(hover:hover)]:${INTERACTIVE_SURFACE}`;

// A page entry (Automations, Agents, …) while its page is open: the highlight is the
// motion span inside it, so the button's own active fill stays off, and the
// label reads as selected like the open conversation's title.
const PAGE_ENTRY_ACTIVE =
  "data-[active=true]:bg-transparent data-[active=true]:font-medium data-[active=true]:text-foreground";
/** The active page's icon takes the theme's colour, on its pill. */
const PAGE_ICON_ACTIVE = "group-data-[active=true]/nav:text-[hsl(var(--primary))]";

/**
 * A sidebar section heading that folds its list ("Workflows", "Pinned",
 * "Chats"): bold and bright with its arrow beside the name, so it reads
 * apart from the (indented, greyer) rows under it.
 *
 * A plain disclosure button rather than Radix Collapsible: its Content hides
 * itself the instant `open` flips, which would cut the list's exit fade.
 * aria-expanded/-controls carry the state for assistive tech.
 */
function SectionToggle({
  label,
  open,
  controlsId,
  onToggle,
}: {
  label: string;
  open: boolean;
  controlsId: string;
  onToggle: () => void;
}) {
  return (
    <SidebarGroupLabel asChild>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={controlsId}
        onClick={onToggle}
        className="group/section mr-2 h-8 gap-1 px-2.5 text-left text-[13px] font-semibold text-foreground transition-colors duration-150 hover:text-foreground focus-visible:text-foreground"
      >
        <span>{label}</span>
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "!size-3.5 text-muted-foreground opacity-70 transition-[transform,opacity] duration-200 ease-out group-hover/section:opacity-100 group-focus-visible/section:opacity-100 motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
      </button>
    </SidebarGroupLabel>
  );
}

/**
 * One folding section of the sidebar (Workflows, Pinned, Chats): the heading
 * and the list it folds. The three share this one path, so they expand and
 * collapse alike: the list fades in and drops into place
 * (`sectionListMotion`), its rows fade in on a short stagger (`rowMotion`, see
 * `SidebarSectionRows`), and on collapse it all mirrors back out.
 */
function SidebarSection({
  label,
  open,
  onToggle,
  listId,
  groupClassName,
  listClassName,
  contentClassName,
  listRef,
  onScroll,
  children,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
  listId: string;
  groupClassName?: string;
  /** The list's own box: its cap (a long list scrolls on its own) and padding. */
  listClassName?: string;
  contentClassName?: string;
  listRef?: React.Ref<HTMLDivElement>;
  onScroll?: React.UIEventHandler<HTMLDivElement>;
  children: React.ReactNode;
}) {
  const reduceMotion = useReducedMotion();
  return (
    <SidebarGroup className={cn("gap-2 pb-0 pl-0 pr-0", groupClassName)}>
      <SectionToggle label={label} open={open} controlsId={listId} onToggle={onToggle} />
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="list"
            id={listId}
            ref={listRef}
            onScroll={onScroll}
            // The chat lists' scrollbar styling (scrollbars.css).
            data-sidebar="chats-list"
            data-motion="section-list"
            className={cn("overflow-y-auto overflow-x-hidden pr-2", listClassName)}
            // Lets the rows' layout animations account for this list's scroll.
            layoutScroll
            {...sectionListMotion(reduceMotion)}
          >
            {/* The rows hang under the heading like files under a folder:
                indented, along a faint guide line. */}
            <SidebarGroupContent
              className={cn("ml-3.5 w-auto border-l border-[hsl(var(--sidebar-border))] pl-1.5", contentClassName)}
            >
              {children}
            </SidebarGroupContent>
          </motion.div>
        )}
      </AnimatePresence>
    </SidebarGroup>
  );
}

/**
 * A section's rows: they fade in (staggered) as the list opens, and leave
 * sliding out. `initial={false}` skips the entrance, for rows that were
 * already on screen in another form (the Chats list leaving its virtualized one).
 */
function SidebarSectionRows({
  initial = true,
  children,
}: {
  initial?: boolean;
  children: React.ReactNode;
}) {
  return (
    <SidebarMenu className="!gap-0">
      <AnimatePresence initial={initial}>{children}</AnimatePresence>
    </SidebarMenu>
  );
}

function ChatSidebar({
  conversations,
  currentConversationId,
  onSelectConversation,
  onDeleteConversation,
  onRenameConversation,
  onArchiveConversation,
  onTogglePinConversation,
  onReportConversation,
  onPrefetchConversation,
  onLoadMore,
  isLoadingMore,
  isInitialLoading,
  hasMore,
  onTitleClick,
  onNewChat,
  onOpenSearch,
  onOpenAutomations,
  automationsRunningCount = 0,
  onOpenAgents,
  onOpenArtifacts,
  onOpenPlugins,
  activePage = null,
  workflows = [],
  activeWorkflowId = null,
  onOpenWorkflow,
  onOpenSettings,
  onEditProfile,
  onOpenShortcuts,
  onOpenHelp,
  onOpenLanguage,
  onLogout,
  userProfile,
  contextControl = null,
  getStarted = null,
  accounts = [],
  canAddAccount = false,
  maxAccounts = 0,
  busyAccountId = null,
  onSelectAccount,
  onAddAccount,
  onLogoutAccount,
  onLogoutAllAccounts,
  dismissFloatingUiSignal = 0,
  onFloatingUiStateChange,
  sidebarInteractionHook,
}: ChatSidebarProps) {
  const { t, i18n } = useTranslation("chat");
  const { isMobile, setOpenMobile, state, toggleSidebar } = useSidebar();
  const isCollapsed = !isMobile && state === "collapsed";
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const reduceMotion = useReducedMotion();
  // Each section heading folds its list away; remembered per browser.
  const [workflowsOpen, setWorkflowsOpen] = React.useState(() =>
    loadSidebarSectionOpen("workflows"),
  );
  const [pinnedOpen, setPinnedOpen] = React.useState(() => loadSidebarSectionOpen("pinned"));
  const [chatsOpen, setChatsOpen] = React.useState(() => loadSidebarSectionOpen("chats"));
  React.useEffect(() => {
    saveSidebarSectionOpen("workflows", workflowsOpen);
  }, [workflowsOpen]);
  React.useEffect(() => {
    saveSidebarSectionOpen("pinned", pinnedOpen);
  }, [pinnedOpen]);
  React.useEffect(() => {
    saveSidebarSectionOpen("chats", chatsOpen);
  }, [chatsOpen]);
  const workflowsListId = React.useId();
  const pinnedListId = React.useId();
  const chatsListId = React.useId();
  const rawProfileName =
    userProfile?.displayName ?? userProfile?.fullName ?? userProfile?.username ?? "";
  const profileName = rawProfileName.trim() || t("accountMenu.profileFallback");
  // Two-letter avatar initials (e.g. "kostas mpouros" -> "KM"): first letters of
  // the first two name parts, or the first two characters of a single-token
  // name. Always upper-cased so the avatar reads the same however the name was
  // entered, matching the account switcher's avatars.
  const nameParts = profileName.split(/\s+/).filter(Boolean);
  const profileInitials = (
    (nameParts.length >= 2
      ? nameParts[0].charAt(0) + nameParts[1].charAt(0)
      : profileName.slice(0, 2)) || "P"
  ).toUpperCase();
  const profileEmail = (userProfile?.email ?? t("accountMenu.openProfile")).trim();
  // The Language row shows the language on screen, in its own name.
  const currentLanguage = uiLanguageInfo(i18n.resolvedLanguage ?? i18n.language);
  const avatarUrl = userProfile?.avatarUrl || null;
  // Only worth a submenu when there is somewhere to switch to, or room to add
  // one. With the feature off the backend sends nothing and this stays false.
  const showAccountSwitcher = accounts.length > 1 || (accounts.length > 0 && canAddAccount);
  const [openActionMenuId, setOpenActionMenuId] = React.useState<string | null>(null);
  // The row whose right-click menu is open: it keeps the hover surface so the
  // pointer-anchored menu still shows which chat it acts on.
  const [contextMenuId, setContextMenuId] = React.useState<string | null>(null);
  // Radix's context menu cannot be closed from outside (it has no `open`
  // prop), so a dismissal from the shell remounts the menus by bumping this key.
  const [contextMenuEpoch, setContextMenuEpoch] = React.useState(0);
  const [renamingConversationId, setRenamingConversationId] = React.useState<string | null>(null);
  const [renameDraft, setRenameDraft] = React.useState("");
  const [isSubmittingRename, setIsSubmittingRename] = React.useState(false);
  const renameInputRef = React.useRef<HTMLTextAreaElement | null>(null);
  const renameContainerRef = React.useRef<HTMLDivElement | null>(null);
  // Hands focus to a chat's row when the row remounts (see ConversationRow).
  const rowFocusHandoffRef = React.useRef<RowFocusHandoff | null>(null);

  const handleConversationSelect = React.useCallback(
    (conversation: ConversationSummary) => {
      setOpenActionMenuId(null);
      onSelectConversation(conversation);
      if (isMobile) {
        setOpenMobile(false);
      }
    },
    [onSelectConversation, isMobile, setOpenMobile, setOpenActionMenuId],
  );

  const handleTitleClickInternal = React.useCallback(() => {
    if (isCollapsed) {
      toggleSidebar();
      return;
    }
    onTitleClick();
    if (isMobile) {
      setOpenMobile(false);
    }
  }, [isCollapsed, toggleSidebar, onTitleClick, isMobile, setOpenMobile]);

  const handleNewChatClick = React.useCallback(() => {
    onNewChat();
    if (isMobile) {
      setOpenMobile(false);
    }
  }, [onNewChat, isMobile, setOpenMobile]);

  const handleSearchClick = React.useCallback(() => {
    onOpenSearch();
    if (isMobile) {
      setOpenMobile(false);
    }
  }, [onOpenSearch, isMobile, setOpenMobile]);

  const handleAutomationsClick = React.useCallback(() => {
    onOpenAutomations?.();
    if (isMobile) {
      setOpenMobile(false);
    }
  }, [onOpenAutomations, isMobile, setOpenMobile]);

  const handleWorkflowClick = React.useCallback(
    (workflowId: string) => {
      setOpenActionMenuId(null);
      onOpenWorkflow?.(workflowId);
      if (isMobile) {
        setOpenMobile(false);
      }
    },
    [onOpenWorkflow, isMobile, setOpenMobile],
  );

  const handleAgentsClick = React.useCallback(() => {
    onOpenAgents?.();
    if (isMobile) {
      setOpenMobile(false);
    }
  }, [onOpenAgents, isMobile, setOpenMobile]);

  const handleArtifactsClick = React.useCallback(() => {
    onOpenArtifacts?.();
    if (isMobile) {
      setOpenMobile(false);
    }
  }, [onOpenArtifacts, isMobile, setOpenMobile]);

  const handlePluginsClick = React.useCallback(() => {
    onOpenPlugins?.();
    if (isMobile) {
      setOpenMobile(false);
    }
  }, [onOpenPlugins, isMobile, setOpenMobile]);

  // The open page's entry: its highlight appears in place (SelectedIndicator).
  const pageHighlight = (page: SidebarPage) =>
    activePage === page ? (
      // A soft pill in the theme's colour (no side bar): it reads at a glance in
      // the open rail and in the collapsed one.
      <SelectedIndicator className="absolute inset-0 z-0 rounded-xl bg-[hsl(var(--primary)/0.1)] ring-1 ring-inset ring-[hsl(var(--primary)/0.16)]" data-indicator="page" />
    ) : null;

  // The top menu. On a short window the bottom entries move behind a More
  // row (useSidebarNavFit), so the section lists keep room for past chats.
  const navItems: SidebarNavItem[] = [
    { key: "search", label: t("sidebar.search"), icon: Search, onClick: handleSearchClick, tour: "workspace" },
    { key: "artifacts", page: "artifacts", label: t("sidebar.artifacts"), icon: Shapes, onClick: handleArtifactsClick, tour: "workspace" },
    // Plugins (plan 39): below Artifacts, above Automations (Q7).
    { key: "plugins", page: "plugins", label: t("sidebar.plugins"), icon: PluginsIcon, onClick: handlePluginsClick, tour: "workspace" },
    {
      key: "automations",
      page: "automations",
      label: t("sidebar.automations"),
      icon: Workflow,
      onClick: handleAutomationsClick,
      tour: "workspace",
      badge: automationsRunningCount,
    },
    { key: "agents", page: "agents", label: t("sidebar.agents"), icon: AgentsIcon, onClick: handleAgentsClick, tour: "agents" },
  ];
  const navSlots = useSidebarNavFit(navItems.length);
  const navOverflows = navSlots < navItems.length;
  const shownNav = navOverflows ? navItems.slice(0, navSlots - 1) : navItems;
  const hiddenNav = navOverflows ? navItems.slice(navSlots - 1) : [];
  // The open page, when its entry is behind More: the More row wears its highlight.
  const hiddenActive = hiddenNav.find((item) => item.page && item.page === activePage);
  const hiddenBadge = hiddenNav.reduce((sum, item) => sum + (item.badge ?? 0), 0);
  const [navMoreOpen, setNavMoreOpen] = React.useState(false);

  const navBadge = (count: number | undefined) =>
    count && count > 0 ? (
      <span
        className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground"
        aria-label={t("sidebar.automationsRunning", { count })}
      >
        {count}
      </span>
    ) : null;

  const renderNavRow = (item: SidebarNavItem) => {
    const Icon = item.icon;
    const active = item.page !== undefined && activePage === item.page;
    return (
      <SidebarMenuItem key={item.key}>
        <SidebarMenuButton
          size="lg"
          data-tour={item.tour}
          onClick={item.onClick}
          isActive={item.page ? active : undefined}
          aria-current={active ? "page" : undefined}
          className={cn(NAV_ROW, item.page && PAGE_ENTRY_ACTIVE)}
          tooltip={item.label}
        >
          {item.page ? pageHighlight(item.page) : null}
          <div
            className={cn(
              "relative z-[1] grid size-9 flex-shrink-0 place-items-center",
              item.page && PAGE_ICON_ACTIVE,
            )}
          >
            <Icon className={`!h-[18px] !w-[18px] ${NAV_ICON_MOTION}`} />
            {navBadge(item.badge)}
          </div>
          <span className={cn("relative z-[1]", RAIL_LABEL)}>{item.label}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };

  // Profile popover (the ChatGPT-style menu on the footer account button).
  const [profileMenuOpen, setProfileMenuOpen] = React.useState(false);
  // A finger opens the sidebar's menus on the tap's click (see the hook).
  const touchMenuTrigger = useTouchMenuTrigger();
  // Mobile only: whether the profile header has expanded the account list,
  // and whether "Log out" has expanded the per-account choices.
  const [mobileAccountsOpen, setMobileAccountsOpen] = React.useState(false);
  const [mobileLogoutOpen, setMobileLogoutOpen] = React.useState(false);
  const mobileLogoutListRef = React.useRef<HTMLDivElement | null>(null);
  // Collapse both whenever the menu closes, however it closed — several paths
  // call setProfileMenuOpen(false) directly, which bypasses onOpenChange.
  React.useEffect(() => {
    if (!profileMenuOpen) {
      setMobileAccountsOpen(false);
      setMobileLogoutOpen(false);
    }
  }, [profileMenuOpen]);
  // "Log out" is the menu's last row, so its choices open below the fold of
  // the scrolling menu on a short screen — bring them into view.
  React.useEffect(() => {
    if (mobileLogoutOpen) mobileLogoutListRef.current?.scrollIntoView({ block: "nearest" });
  }, [mobileLogoutOpen]);
  const mobileSwitcher = isMobile && showAccountSwitcher;
  const handleProfileMenuAction = React.useCallback(
    (action: () => void) => {
      action();
      if (isMobile) {
        setOpenMobile(false);
      }
    },
    [isMobile, setOpenMobile],
  );

  const handleScroll: React.UIEventHandler<HTMLDivElement> = React.useCallback(
    (event) => {
      if (!chatsOpen || isLoadingMore || !hasMore) return;
      const el = event.currentTarget;
      const threshold = 16;
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - threshold) {
        onLoadMore();
      }
    },
    [chatsOpen, isLoadingMore, hasMore, onLoadMore],
  );

  // Fill a short list until it scrolls. Not while the section is folded: the
  // empty area would always look "unfilled" and page through every chat.
  React.useEffect(() => {
    if (isCollapsed || !chatsOpen || isLoadingMore || !hasMore) {
      return;
    }
    const el = contentRef.current;
    if (!el) {
      return;
    }
    if (el.scrollHeight <= el.clientHeight + 4) {
      onLoadMore();
    }
  }, [chatsOpen, conversations.length, hasMore, isCollapsed, isLoadingMore, onLoadMore]);

  const {
    isLogoHovered,
    handleSidebarMouseEnter,
    handleSidebarMouseLeave,
    toggleCollapsedOnBlankArea,
  } = sidebarInteractionHook({
    isCollapsed,
    toggleSidebar,
  });

  const handleStartRename = React.useCallback(
    (conversationId: string, currentTitle: string) => {
      if (!onRenameConversation) return;
      setOpenActionMenuId(null);
      setRenamingConversationId(conversationId);
      setRenameDraft(currentTitle);
      setIsSubmittingRename(false);
    },
    [onRenameConversation],
  );

  const handleCancelRename = React.useCallback(() => {
    setRenamingConversationId(null);
    setRenameDraft("");
    setIsSubmittingRename(false);
  }, []);

  const handleSubmitRename = React.useCallback(async () => {
    if (!renamingConversationId || !onRenameConversation) return;
    const trimmed = renameDraft.trim();
    if (isSubmittingRename) return;
    if (!trimmed) return;
    setIsSubmittingRename(true);
    try {
      await onRenameConversation(renamingConversationId, trimmed);
      setRenamingConversationId(null);
      setRenameDraft("");
    } catch (error) {
      console.error("Failed to rename conversation:", error);
    } finally {
      setIsSubmittingRename(false);
    }
  }, [isSubmittingRename, onRenameConversation, renameDraft, renamingConversationId]);

  React.useEffect(() => {
    if (!renamingConversationId) return;
    const raf = requestAnimationFrame(() => {
      if (renameInputRef.current) {
        renameInputRef.current.focus();
        renameInputRef.current.select();
      }
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        handleCancelRename();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (renameContainerRef.current && target && renameContainerRef.current.contains(target)) {
        return;
      }
      handleCancelRename();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [handleCancelRename, renamingConversationId]);

  React.useEffect(() => {
    onFloatingUiStateChange?.(
      Boolean(openActionMenuId || contextMenuId || renamingConversationId || profileMenuOpen),
    );
  }, [
    onFloatingUiStateChange,
    openActionMenuId,
    contextMenuId,
    renamingConversationId,
    profileMenuOpen,
  ]);

  const lastDismissFloatingUiSignalRef = React.useRef(dismissFloatingUiSignal);
  React.useEffect(() => {
    if (dismissFloatingUiSignal === lastDismissFloatingUiSignalRef.current) {
      return;
    }

    lastDismissFloatingUiSignalRef.current = dismissFloatingUiSignal;
    setOpenActionMenuId(null);
    setProfileMenuOpen(false);
    // Only remount when a right-click menu is actually open: the remount
    // reaches every conversation row.
    if (contextMenuId) {
      setContextMenuId(null);
      setContextMenuEpoch((epoch) => epoch + 1);
    }
    handleCancelRename();
  }, [contextMenuId, dismissFloatingUiSignal, handleCancelRename]);

  // The rows' callbacks: stable, so a memoized row re-renders only when its
  // own props change (plan 45) — never on a rename keystroke in another row.
  const rowHandlers = useStableHandlers({
    onSelect: handleConversationSelect,
    onStartRename: handleStartRename,
    onSubmitRename: handleSubmitRename,
    onTogglePin: onTogglePinConversation,
    onArchive: onArchiveConversation,
    onReport: onReportConversation,
    onDelete: onDeleteConversation,
    onPrefetch: onPrefetchConversation,
  });
  const handleActionMenuOpenChange = React.useCallback(
    (conversationId: string, isOpen: boolean) => setOpenActionMenuId(isOpen ? conversationId : null),
    [],
  );
  const handleActionMenuToggle = React.useCallback(
    (conversationId: string) =>
      setOpenActionMenuId((current) => (current === conversationId ? null : conversationId)),
    [],
  );
  const handleContextMenuOpenChange = React.useCallback(
    (conversationId: string, isOpen: boolean) =>
      setContextMenuId((current) =>
        isOpen ? conversationId : current === conversationId ? null : current,
      ),
    [],
  );

  // Pinned and Chats are disjoint views over the one conversations list, so
  // every existing update (rename, delete, streaming, new message) reaches a
  // row in whichever section shows it. Pins sort newest-pinned first.
  const pinnedConversations = React.useMemo(
    () =>
      conversations
        .filter((conversation) => conversation.isPinned)
        .sort((a, b) => pinnedTime(b) - pinnedTime(a)),
    [conversations],
  );
  const chatConversations = React.useMemo(
    () => conversations.filter((conversation) => !conversation.isPinned),
    [conversations],
  );
  const virtualizeChats = chatConversations.length > VIRTUALIZE_CHATS_AT;
  // Whether the Chats list was virtualized on the last commit: a list that
  // leaves that form shows rows already on screen, so they skip their entrance.
  const chatsWereVirtualizedRef = React.useRef(virtualizeChats);
  React.useEffect(() => {
    chatsWereVirtualizedRef.current = virtualizeChats;
  }, [virtualizeChats]);

  const showEmptyState =!isInitialLoading && !isLoadingMore && conversations.length === 0;
  const showInitialSkeleton = isInitialLoading || (isLoadingMore && conversations.length === 0);
  // Every loaded chat is pinned: say where the rest will go instead of "no conversations".
  const showAllPinnedHint =
    !showInitialSkeleton && !showEmptyState && !isLoadingMore && chatConversations.length === 0;

  // A workflow's entry: the conversation row itself (SidebarListRow, whose
  // highlight is the chat rows' one), with no actions menu —
  // the workflow view is where a workflow is acted on — but the menu's space
  // kept, so titles truncate at the same edge.
  const renderWorkflowRow = (workflow: WorkflowSummary, index: number) => {
    const isActive = workflow.id === activeWorkflowId;
    return (
      <MotionMenuItem key={workflow.id} data-motion="row" {...rowMotion(reduceMotion, index)}>
        <SidebarListRow
          isActive={isActive}
          reserveActionSpace
          aria-current={isActive ? "page" : undefined}
          onClick={() => handleWorkflowClick(workflow.id)}
          tooltip={{
            children: (
              <div className="flex max-w-xs flex-col gap-0.5">
                <span className="text-sm font-medium">{workflow.name}</span>
                {workflow.description && (
                  <span className="text-xs leading-snug text-muted-foreground">
                    {workflow.description}
                  </span>
                )}
              </div>
            ),
          }}
        >
          {/* A workflow reads apart from a chat at a glance: its glyph first. */}
          <span
            aria-hidden
            data-testid="sidebar-workflow-icon"
            className={cn(
              "relative z-[1] flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md transition-colors duration-150",
              isActive
                ? "bg-primary/[0.14] text-primary"
                : "bg-primary/[0.07] text-primary/70 group-hover/row:text-primary",
            )}
          >
            <Workflow className="!h-3 !w-3" />
          </span>
          <SidebarListRowTitle>{workflow.name}</SidebarListRowTitle>
        </SidebarListRow>
      </MotionMenuItem>
    );
  };

  // One row renderer for both sections: Pinned and Chats are views over the
  // same list, so rename, delete and the streaming spinner behave identically.
  // `virtualOffset` places the row in the virtualized Chats list.
  const renderConversationRow = (
    conversation: ConversationSummary,
    index: number,
    virtualOffset?: number,
    measureRef?: (element: Element | null) => void,
  ) => {
    const isRenaming = renamingConversationId === conversation.id;
    return (
      <ConversationRow
        key={conversation.id}
        conversation={conversation}
        index={index}
        isActive={conversation.id === currentConversationId}
        isRenaming={isRenaming}
        isActionMenuOpen={openActionMenuId === conversation.id}
        isContextMenuOpen={contextMenuId === conversation.id}
        contextMenuEpoch={contextMenuEpoch}
        renameDraft={isRenaming ? renameDraft : ""}
        isSubmittingRename={isRenaming && isSubmittingRename}
        virtualOffset={virtualOffset}
        measureRef={measureRef}
        renameInputRef={renameInputRef}
        renameContainerRef={renameContainerRef}
        focusHandoffRef={rowFocusHandoffRef}
        onSelect={rowHandlers.onSelect}
        onStartRename={rowHandlers.onStartRename}
        onRenameDraftChange={setRenameDraft}
        onSubmitRename={rowHandlers.onSubmitRename}
        onCancelRename={handleCancelRename}
        onActionMenuOpenChange={handleActionMenuOpenChange}
        onActionMenuToggle={handleActionMenuToggle}
        onContextMenuOpenChange={handleContextMenuOpenChange}
        onTogglePin={rowHandlers.onTogglePin}
        onArchive={rowHandlers.onArchive}
        onReport={rowHandlers.onReport}
        onDelete={rowHandlers.onDelete}
        onPrefetch={rowHandlers.onPrefetch}
      />
    );
  };

  // Shared between the desktop Help flyout and the mobile flattened section. A
  // Radix SubContent can only open left/right of its trigger; on a phone the
  // parent menu already spans the viewport, so neither side fits and the flyout
  // clips off-screen — on mobile these render inline in the main menu instead.
  // "Log out of <account>" for every signed-in account, plus log out of all.
  // Shared by the desktop flyout and the inline mobile section below.
  const logoutAccountItems = (
    <>
      {accounts.map((account) => (
        <DropdownMenu.Item
          key={account.id}
          onSelect={() => handleProfileMenuAction(() => onLogoutAccount?.(account))}
          className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none"
        >
          <span
            aria-hidden
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[11px] font-semibold text-primary"
          >
            {(account.displayName || account.username || "?")
              .split(/\s+/)
              .slice(0, 2)
              .map((part) => part.charAt(0).toUpperCase())
              .join("")}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {t("accountMenu.logOutOf", { account: account.email || account.username })}
          </span>
        </DropdownMenu.Item>
      ))}
      <DropdownMenu.Separator className="my-1 h-px bg-border/60" />
      <DropdownMenu.Item
        onSelect={() => handleProfileMenuAction(() => onLogoutAllAccounts?.())}
        className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-destructive transition-colors data-[highlighted]:bg-destructive/10 data-[highlighted]:text-destructive focus-visible:outline-none data-[highlighted]:outline-none"
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-destructive">
          <LogOut size={16} />
        </span>
        <span>{t("accountMenu.logOutAll")}</span>
      </DropdownMenu.Item>
    </>
  );

  // Its own row, just above Help: shortcuts are used often, the Help flyout is not.
  const shortcutsMenuItem = (
    <DropdownMenu.Item
        onSelect={() => handleProfileMenuAction(onOpenShortcuts)}
        className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none"
      >
        <div className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground">
          <Keyboard size={16} />
        </div>
        <span>{t("accountMenu.shortcuts")}</span>
      </DropdownMenu.Item>
  );

  const helpMenuItems = (
    <>
      <DropdownMenu.Item
        onSelect={() => handleProfileMenuAction(onOpenHelp)}
        className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none"
      >
        <div className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground">
          <HelpCircle size={16} />
        </div>
        <span>{t("accountMenu.helpCenter")}</span>
      </DropdownMenu.Item>
      <DropdownMenu.Separator className="my-1 h-px bg-border/60" />
      <DropdownMenu.Item asChild>
        <a
          href="/terms"
          target="_blank"
          rel="noreferrer"
          className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none"
        >
          <div className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground">
            <FileText size={16} />
          </div>
          <span>{t("accountMenu.terms")}</span>
          {/* Opens in a new tab: say so, to the eye and to a screen reader. */}
          <ArrowUpRight size={14} aria-hidden className="ml-auto text-muted-foreground" />
          <span className="sr-only">{t("accountMenu.opensInNewTab")}</span>
        </a>
      </DropdownMenu.Item>
      <DropdownMenu.Item asChild>
        <a
          href="/privacy"
          target="_blank"
          rel="noreferrer"
          className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none"
        >
          <div className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground">
            <ShieldCheck size={16} />
          </div>
          <span>{t("accountMenu.privacy")}</span>
          {/* Opens in a new tab: say so, to the eye and to a screen reader. */}
          <ArrowUpRight size={14} aria-hidden className="ml-auto text-muted-foreground" />
          <span className="sr-only">{t("accountMenu.opensInNewTab")}</span>
        </a>
      </DropdownMenu.Item>
      <DropdownMenu.Item asChild>
        <a
          href="/cookies"
          target="_blank"
          rel="noreferrer"
          className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none"
        >
          <div className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground">
            <Cookie size={16} />
          </div>
          <span>{t("accountMenu.cookies")}</span>
          <ArrowUpRight size={14} aria-hidden className="ml-auto text-muted-foreground" />
          <span className="sr-only">{t("accountMenu.opensInNewTab")}</span>
        </a>
      </DropdownMenu.Item>
    </>
  );

  return (
    <SidebarRoot
      collapsible="icon"
      // A transparent rail on the shell's tinted frame (WorkspaceShell); the
      // chat card beside it carries the edge, so no border here.
      className="relative overflow-hidden border-r-0 bg-transparent [&_[data-sidebar=sidebar]]:bg-transparent [&_[data-sidebar=sidebar]]:text-foreground"
      onMouseEnter={handleSidebarMouseEnter}
      onMouseLeave={handleSidebarMouseLeave}
    >
      <SidebarHeader className="gap-2.5 px-2 pb-2 pt-4">
        <SidebarMenu className="!gap-0">
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              tooltip={t("sidebar.home")}
              onClick={handleTitleClickInternal}
              className={cn(
                // The same px-1.5 lead in both states (and h-12): the logo sits at
                // the same x and y as every icon below it whether the rail is open
                // or collapsed, so toggling never moves it.
                `group items-center gap-2 rounded-xl bg-transparent px-1.5 py-0 text-left transition [@media(hover:hover)]:${INTERACTIVE_SURFACE}`,
              )}
            >
              <div className="relative flex h-9 w-9 flex-shrink-0 items-center justify-center overflow-hidden rounded-lg transition bg-transparent">
                <BrandLogo
                  label={t("sidebar.logo")}
                  animated="gentle"
                  className={cn(
                    "h-full w-full transition-opacity",
                    isCollapsed && isLogoHovered ? "opacity-0" : "opacity-100",
                  )}
                />
                <PanelLeft
                  className={cn(
                    "absolute inset-0 h-full w-full p-2 text-foreground transition-opacity",
                    isCollapsed && isLogoHovered ? "opacity-100" : "opacity-0",
                  )}
                />
              </div>
              <div className={cn("flex min-w-0 flex-col text-left", RAIL_LABEL)}>
                <span className="truncate text-sm font-semibold text-foreground">{PRODUCT_NAME}</span>
                <span className="truncate text-xs text-muted-foreground">{t("sidebar.workspace")}</span>
              </div>
            </SidebarMenuButton>
            <SidebarMenuAction
              asChild
              showOnHover={false}
              className={cn("right-2 top-1.5 -translate-y-0.5", RAIL_LABEL)}
            >
              <SidebarTrigger
                className={`size-9 [&_svg]:h-5 [&_svg]:w-5 [@media(hover:hover)]:${INTERACTIVE_SURFACE}`}
              />
            </SidebarMenuAction>
          </SidebarMenuItem>
        </SidebarMenu>

        <SidebarMenu className="!gap-0">
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              onClick={handleNewChatClick}
              className={cn(
                // A card when the rail is open; the plain icon row when collapsed.
                // Its 1px border + px-[5px] make the same 6px lead as the px-1.5
                // rows below, so the icon never moves.
                "group/nav !flex !h-10 items-center gap-1 rounded-xl border border-border/70 bg-background px-[5px] py-0 text-sm font-medium text-foreground shadow-sm transition-colors [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))]",
                "group-data-[collapsible=icon]:border-transparent group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:shadow-none",
              )}
              tooltip={t("sidebar.newChat")}
            >
              <div className="grid size-9 flex-shrink-0 place-items-center">
                {/* 20px, not the 18px of the rows below: an outlined square reads
                    smaller than a magnifier or a waveform at the same box size. */}
                <NewChatIcon
                  className={`!h-5 !w-5 ${NAV_ICON_MOTION} motion-safe:[@media(hover:hover)]:group-hover/nav:-rotate-12`}
                />
              </div>
              <span className={RAIL_LABEL}>{t("sidebar.newChat")}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>

        {/* Rows stacked with no gap (36px apart), as ChatGPT's are; each row's
            constant px-1.5 lead keeps its icon pinned. */}
        <SidebarMenu className="!gap-0">
          {shownNav.map(renderNavRow)}
          {hiddenNav.length > 0 ? (
            <SidebarMenuItem>
              <DropdownMenu.Root open={navMoreOpen} onOpenChange={setNavMoreOpen}>
                {/* Tooltip composed by hand, as on the account card: the menu
                    trigger must slot straight onto the real <button>. */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenu.Trigger
                      asChild
                      {...touchMenuTrigger(() => setNavMoreOpen((open) => !open))}
                    >
                      <SidebarMenuButton
                        size="lg"
                        data-tour={hiddenNav.some((item) => item.tour === "agents") ? "agents" : "workspace"}
                        aria-label={t("sidebar.moreAria")}
                        isActive={hiddenActive !== undefined}
                        className={cn(
                          NAV_ROW,
                          PAGE_ENTRY_ACTIVE,
                          navMoreOpen && "bg-[hsl(var(--hover-surface))]",
                        )}
                      >
                        {hiddenActive?.page ? pageHighlight(hiddenActive.page) : null}
                        <div
                          className={cn(
                            "relative z-[1] grid size-9 flex-shrink-0 place-items-center",
                            PAGE_ICON_ACTIVE,
                          )}
                        >
                          <MoreHorizontal className={`!h-[18px] !w-[18px] ${NAV_ICON_MOTION}`} />
                          {navBadge(hiddenBadge)}
                        </div>
                        <span className={cn("relative z-[1]", RAIL_LABEL)}>{t("sidebar.more")}</span>
                      </SidebarMenuButton>
                    </DropdownMenu.Trigger>
                  </TooltipTrigger>
                  <TooltipContent
                    side="right"
                    align="center"
                    hidden={state !== "collapsed" || isMobile || navMoreOpen}
                  >
                    {t("sidebar.moreAria")}
                  </TooltipContent>
                </Tooltip>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    side={isCollapsed ? "right" : "bottom"}
                    sideOffset={isCollapsed ? 10 : 4}
                    align="start"
                    className={`z-50 max-h-[var(--radix-dropdown-menu-content-available-height)] w-56 overflow-y-auto rounded-xl border border-border bg-background p-1.5 text-sm text-foreground shadow-xl focus:outline-none origin-[--radix-dropdown-menu-content-transform-origin] ${RADIX_MOTION.popover}`}
                    onCloseAutoFocus={(event) => event.preventDefault()}
                  >
                    {hiddenNav.map((item) => {
                      const Icon = item.icon;
                      const active = item.page !== undefined && activePage === item.page;
                      return (
                        <DropdownMenu.Item
                          key={item.key}
                          onSelect={item.onClick}
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            "flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none",
                            active && "font-medium text-[hsl(var(--primary))]",
                          )}
                        >
                          <span className="relative grid size-5 place-items-center">
                            <Icon className="h-[18px] w-[18px]" />
                            {navBadge(item.badge)}
                          </span>
                          <span className="flex-1 truncate">{item.label}</span>
                        </DropdownMenu.Item>
                      );
                    })}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </SidebarMenuItem>
          ) : null}
        </SidebarMenu>
      </SidebarHeader>

      {/* The body itself never scrolls: the "Chats" heading stays pinned and
          only the conversation list below it scrolls (and pages in more). */}
      <SidebarContent
        data-tour="history"
        className="flex-1 overflow-hidden pl-3 pr-0 pt-2"
        onClick={toggleCollapsedOnBlankArea}
      >
        {!isCollapsed && (
          <div className={cn("flex min-h-0 flex-1 flex-col", RAIL_REVEAL)}>
            {/* No workflows, no section — like Pinned. One entry per workflow (its
                runs are picked in the workflow view); workflows are created on the
                Automations page (its Workflows area), not from here. */}
            <AnimatePresence initial={false}>
              {workflows.length > 0 && (
                <motion.div
                  key="workflows-section"
                  className="shrink-0"
                  {...sectionListMotion(reduceMotion)}
                >
                  <SidebarSection
                    label={t("sidebar.sections.workflows")}
                    open={workflowsOpen}
                    onToggle={() => setWorkflowsOpen((open) => !open)}
                    listId={workflowsListId}
                    // Five rows (2rem each, no gap) show; the rest scroll inside
                    // the section, with the Chats list's scrollbar.
                    listClassName="max-h-[10rem]"
                  >
                    <SidebarSectionRows>{workflows.map(renderWorkflowRow)}</SidebarSectionRows>
                  </SidebarSection>
                </motion.div>
              )}
            </AnimatePresence>
            {/* No pins, no section: it appears with the first pin and leaves with the last. */}
            <AnimatePresence initial={false}>
              {pinnedConversations.length > 0 && (
                <motion.div
                  key="pinned-section"
                  className="shrink-0"
                  {...sectionListMotion(reduceMotion)}
                >
                  <SidebarSection
                    label={t("sidebar.sections.pinned")}
                    open={pinnedOpen}
                    onToggle={() => setPinnedOpen((open) => !open)}
                    listId={pinnedListId}
                    // Capped so a long pin list scrolls on its own and never
                    // pushes Chats off the screen.
                    listClassName="max-h-[30dvh]"
                  >
                    <SidebarSectionRows>
                      {pinnedConversations.map((conversation, index) =>
                        renderConversationRow(conversation, index),
                      )}
                    </SidebarSectionRows>
                  </SidebarSection>
                </motion.div>
              )}
            </AnimatePresence>
            <SidebarSection
              label={t("sidebar.sections.chats")}
              open={chatsOpen}
              onToggle={() => setChatsOpen((open) => !open)}
              listId={chatsListId}
              groupClassName="min-h-0 flex-1"
              // Flush with the sidebar's right edge so the scrollbar sits
              // there; pr-2 leaves the scrollbar its room.
              listClassName="min-h-0 flex-1 pb-4"
              // Empty, the guide line and the empty note fill the section down
              // to the footer (Context, Get started), instead of a short box.
              contentClassName={cn("min-h-0 flex-1 space-y-2", showEmptyState && "flex min-h-full flex-col")}
              listRef={contentRef}
              onScroll={handleScroll}
            >
              {showInitialSkeleton ? (
                <ConversationLoadingSkeleton />
              ) : showEmptyState ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-1.5 rounded-lg bg-muted/10 py-10 text-center text-muted-foreground">
                  <MessageSquare size={28} className="mb-3 text-muted-foreground/60" />
                  <p className="text-sm">{t("sidebar.empty")}</p>
                </div>
              ) : virtualizeChats ? (
                <VirtualChatRows
                  conversations={chatConversations}
                  keepMountedId={renamingConversationId}
                  renderRow={renderConversationRow}
                />
              ) : (
                <SidebarSectionRows initial={!chatsWereVirtualizedRef.current}>
                  {chatConversations.map((conversation, index) =>
                    renderConversationRow(conversation, index),
                  )}
                </SidebarSectionRows>
              )}
              {showAllPinnedHint && (
                <p className="px-2 py-2 text-xs text-muted-foreground">
                  {t("sidebar.allPinned")}
                </p>
              )}
              {!showInitialSkeleton && isLoadingMore && <ConversationLoadingSkeleton />}
            </SidebarSection>
          </div>
        )}
      </SidebarContent>

      <SidebarFooter className="px-2 pb-3 pt-2">
        <SidebarMenu className="!gap-0">
          {/* Context sits above Get started: the gauge belongs with the chat
              list it measures, the checklist with the profile it leads into. */}
          {contextControl ? contextControl(renderContextRow) : null}
          {getStarted}
          <SidebarMenuItem>
            <DropdownMenu.Root open={profileMenuOpen} onOpenChange={setProfileMenuOpen}>
              {/* Tooltip composed manually (not via SidebarMenuButton's `tooltip` prop):
                  the dropdown trigger must slot straight onto the real <button> — the
                  prop variant would wrap it in a Tooltip and break the asChild chain. */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenu.Trigger
                    asChild
                    {...touchMenuTrigger(() => setProfileMenuOpen((open) => !open))}
                  >
                    <SidebarMenuButton
                      size="lg"
                      data-tour="profile"
                      className={cn(
                        // A card when the rail is open, like New chat; frozen by construction:
                        // the same h-14 and the same 6px lead (1px border + px-[5px]) in both
                        // states keep the avatar pinned at the same x and y (centered when
                        // collapsed, see SIDEBAR_WIDTH_ICON), so toggling never shifts it.
                        "!flex !h-14 items-center gap-2 rounded-2xl border border-border/60 bg-background px-[5px] py-2 shadow-sm transition-colors [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))]",
                        "group-data-[collapsible=icon]:border-transparent group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:shadow-none",
                        "group-data-[collapsible=icon]:[@media(hover:hover)]:hover:bg-transparent group-data-[collapsible=icon]:focus-visible:bg-transparent group-data-[collapsible=icon]:active:bg-transparent",
                        profileMenuOpen && "bg-[hsl(var(--hover-surface))]",
                      )}
                    >
                      <div className="grid size-9 flex-shrink-0 place-items-center overflow-hidden rounded-full bg-primary text-primary-foreground">
                        {avatarUrl ? (
                          <img
                            src={avatarUrl}
                            alt={profileName}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <span className="text-sm font-semibold">{profileInitials}</span>
                        )}
                      </div>
                      <div className={cn("flex min-w-0 flex-1 flex-col", RAIL_LABEL)}>
                        <span className="truncate text-sm font-medium text-foreground">
                          {profileName}
                        </span>
                        <span className="truncate text-xs text-muted-foreground">
                          {profileEmail}
                        </span>
                      </div>
                      <ChevronsUpDown
                        className={cn(
                          "ml-auto h-4 w-4 flex-shrink-0 text-muted-foreground",
                          RAIL_LABEL,
                        )}
                      />
                    </SidebarMenuButton>
                  </DropdownMenu.Trigger>
                </TooltipTrigger>
                <TooltipContent
                  side="right"
                  align="center"
                  hidden={state !== "collapsed" || isMobile || profileMenuOpen}
                >
                  <div className="flex flex-col text-left">
                    <span className="text-sm font-semibold">{profileName}</span>
                    <span className="text-xs text-muted-foreground">{profileEmail}</span>
                  </div>
                </TooltipContent>
              </Tooltip>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  side={isCollapsed ? "right" : "top"}
                  sideOffset={10}
                  align={isCollapsed ? "end" : "start"}
                  // Scroll rather than overflow: on mobile the account rows render
                  // inline (below), so the menu can outgrow a short screen.
                  className={`z-50 max-h-[var(--radix-dropdown-menu-content-available-height)] w-64 overflow-y-auto rounded-xl border border-border bg-background p-1.5 text-sm text-foreground shadow-xl focus:outline-none origin-[--radix-dropdown-menu-content-transform-origin] ${RADIX_MOTION.popover}`}
                  onCloseAutoFocus={(event) => event.preventDefault()}
                >
                  {/* Identity header. With other accounts available it becomes a
                      submenu holding the switcher; otherwise it stays what it was
                      and opens the Edit profile dialog. Radix's Sub opens on hover
                      *and* on click/keyboard, so the switcher is reachable by
                      touch and by arrow keys without extra handling. On mobile the
                      switcher renders inline below instead — a side flyout has no
                      room beside the menu on a phone and hangs off the screen. */}
                  {showAccountSwitcher && !isMobile ? (
                    <DropdownMenu.Sub>
                      <DropdownMenu.SubTrigger className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] data-[state=open]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none">
                        <div className="sidebar-icon-badge grid size-9 flex-shrink-0 place-items-center overflow-hidden rounded-xl text-primary">
                          {avatarUrl ? (
                            <img
                              src={avatarUrl}
                              alt={profileName}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <span className="text-sm font-semibold">{profileInitials}</span>
                          )}
                        </div>
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-sm font-medium text-foreground">
                            {profileName}
                          </span>
                          <span className="truncate text-xs text-muted-foreground">
                            {profileEmail}
                          </span>
                        </div>
                        <ChevronRight
                          size={16}
                          className="ml-auto flex-shrink-0 text-muted-foreground"
                        />
                      </DropdownMenu.SubTrigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.SubContent
                          sideOffset={8}
                          className={`z-50 rounded-xl border border-border bg-background text-sm text-foreground shadow-xl focus:outline-none origin-[--radix-dropdown-menu-content-transform-origin] ${RADIX_MOTION.popover}`}
                        >
                          <AccountMenu
                            accounts={accounts}
                            canAddAccount={canAddAccount}
                            maxAccounts={maxAccounts}
                            busyAccountId={busyAccountId}
                            onSelectAccount={(account) => {
                              setProfileMenuOpen(false);
                              onSelectAccount?.(account);
                            }}
                            onAddAccount={() => {
                              setProfileMenuOpen(false);
                              onAddAccount?.();
                            }}
                          />
                        </DropdownMenu.SubContent>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Sub>
                  ) : (
                    <DropdownMenu.Item
                      // On mobile with other accounts available, this row is the
                      // switcher: it expands the account list in place (a side
                      // flyout has no room on a phone). Otherwise it opens the
                      // Edit profile dialog, as it always has.
                      onSelect={(event) => {
                        if (mobileSwitcher) {
                          event.preventDefault(); // keep the menu open
                          setMobileAccountsOpen((open) => !open);
                          return;
                        }
                        handleProfileMenuAction(onEditProfile);
                      }}
                      aria-expanded={mobileSwitcher ? mobileAccountsOpen : undefined}
                      aria-controls={mobileSwitcher ? "mobile-account-list" : undefined}
                      className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none"
                    >
                      <div className="sidebar-icon-badge grid size-9 flex-shrink-0 place-items-center overflow-hidden rounded-xl text-primary">
                        {avatarUrl ? (
                          <img
                            src={avatarUrl}
                            alt={profileName}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <span className="text-sm font-semibold">{profileInitials}</span>
                        )}
                      </div>
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-sm font-medium text-foreground">
                          {profileName}
                        </span>
                        <span className="truncate text-xs text-muted-foreground">
                          {profileEmail}
                        </span>
                      </div>
                      <ChevronRight
                        size={16}
                        aria-hidden
                        className={cn(
                          "ml-auto flex-shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
                          mobileAccountsOpen && "rotate-90",
                        )}
                      />
                    </DropdownMenu.Item>
                  )}

                  {mobileSwitcher && mobileAccountsOpen ? (
                    <div
                      id="mobile-account-list"
                      className="animate-in fade-in-0 slide-in-from-top-1 duration-150 motion-reduce:animate-none"
                    >
                      <AccountMenuItems
                        accounts={accounts}
                        canAddAccount={canAddAccount}
                        maxAccounts={maxAccounts}
                        busyAccountId={busyAccountId}
                        onSelectAccount={(account) => {
                          setProfileMenuOpen(false);
                          handleProfileMenuAction(() => onSelectAccount?.(account));
                        }}
                        onAddAccount={() => {
                          setProfileMenuOpen(false);
                          handleProfileMenuAction(() => onAddAccount?.());
                        }}
                      />
                    </div>
                  ) : null}

                  <DropdownMenu.Separator className="my-1 h-px bg-border/60" />

                  <DropdownMenu.Item
                    onSelect={() =>
                      handleProfileMenuAction(() => onOpenSettings("personalization"))
                    }
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none"
                  >
                    <div className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground">
                      <Palette size={16} />
                    </div>
                    <span>{t("accountMenu.personalization")}</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => handleProfileMenuAction(onEditProfile)}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none"
                  >
                    <div className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground">
                      <UserRound size={16} />
                    </div>
                    <span>{t("accountMenu.profile")}</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => handleProfileMenuAction(() => onOpenSettings("general"))}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none"
                  >
                    <div className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground">
                      <Settings size={16} />
                    </div>
                    <span>{t("accountMenu.settings")}</span>
                  </DropdownMenu.Item>

                  <DropdownMenu.Separator className="my-1 h-px bg-border/60" />

                  {onOpenLanguage ? (
                    <DropdownMenu.Item
                      onSelect={() => handleProfileMenuAction(onOpenLanguage)}
                      className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none"
                    >
                      <div className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground">
                        <Languages size={16} />
                      </div>
                      <span>{t("accountMenu.language")}</span>
                      <span lang={currentLanguage.code} className="ms-auto truncate text-xs text-muted-foreground">
                        {currentLanguage.nativeName}
                      </span>
                    </DropdownMenu.Item>
                  ) : null}
                  {shortcutsMenuItem}
                  {isMobile ? (
                    helpMenuItems
                  ) : (
                    <DropdownMenu.Sub>
                      <DropdownMenu.SubTrigger className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] data-[state=open]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none">
                        <div className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground">
                          <LifeBuoy size={16} />
                        </div>
                        <span>{t("accountMenu.help")}</span>
                        <ChevronRight size={16} className="ml-auto text-muted-foreground" />
                      </DropdownMenu.SubTrigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.SubContent
                          sideOffset={8}
                          className={`z-50 w-56 rounded-xl border border-border bg-background p-1.5 text-sm text-foreground shadow-xl focus:outline-none origin-[--radix-dropdown-menu-content-transform-origin] ${RADIX_MOTION.popover}`}
                        >
                          {helpMenuItems}
                        </DropdownMenu.SubContent>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Sub>
                  )}

                  <DropdownMenu.Separator className="my-1 h-px bg-border/60" />

                  {accounts.length > 1 && isMobile ? (
                    /* Mobile: one "Log out" row that expands the choices in place,
                       like the account header above — a flyout has no room beside
                       the menu on a phone. */
                    <>
                      <DropdownMenu.Item
                        onSelect={(event) => {
                          event.preventDefault(); // keep the menu open
                          setMobileLogoutOpen((open) => !open);
                        }}
                        aria-expanded={mobileLogoutOpen}
                        aria-controls="mobile-logout-list"
                        className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 text-destructive transition-colors data-[highlighted]:bg-destructive/10 data-[highlighted]:text-destructive focus-visible:outline-none data-[highlighted]:outline-none"
                      >
                        <div className="flex h-7 w-7 items-center justify-center rounded-md text-destructive">
                          <LogOut size={16} />
                        </div>
                        <span>{t("accountMenu.logOut")}</span>
                        <ChevronRight
                          size={16}
                          aria-hidden
                          className={cn(
                            "ml-auto flex-shrink-0 text-destructive/70 transition-transform duration-200 motion-reduce:transition-none",
                            mobileLogoutOpen && "rotate-90",
                          )}
                        />
                      </DropdownMenu.Item>
                      {mobileLogoutOpen ? (
                        <div
                          id="mobile-logout-list"
                          ref={mobileLogoutListRef}
                          className="animate-in fade-in-0 slide-in-from-top-1 duration-150 motion-reduce:animate-none"
                        >
                          {logoutAccountItems}
                        </div>
                      ) : null}
                    </>
                  ) : accounts.length > 1 ? (
                    /* With several accounts signed in, "Log out" has to ask which
                       one — otherwise the only way to sign out of a specific
                       account is to switch to it first. Same submenu pattern as
                       Help and the account switcher above. */
                    <DropdownMenu.Sub>
                      <DropdownMenu.SubTrigger className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 text-destructive transition-colors data-[highlighted]:bg-destructive/10 data-[highlighted]:text-destructive data-[state=open]:bg-destructive/10 focus-visible:outline-none data-[highlighted]:outline-none">
                        <div className="flex h-7 w-7 items-center justify-center rounded-md text-destructive">
                          <LogOut size={16} />
                        </div>
                        <span>{t("accountMenu.logOut")}</span>
                        <ChevronRight size={16} className="ml-auto text-destructive/70" />
                      </DropdownMenu.SubTrigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.SubContent
                          sideOffset={8}
                          className={`z-50 w-[19rem] rounded-xl border border-border bg-background p-1.5 text-sm text-foreground shadow-xl focus:outline-none origin-[--radix-dropdown-menu-content-transform-origin] ${RADIX_MOTION.popover}`}
                        >
                          {logoutAccountItems}
                        </DropdownMenu.SubContent>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Sub>
                  ) : (
                    <DropdownMenu.Item
                      onSelect={() => handleProfileMenuAction(onLogout)}
                      className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 text-destructive transition-colors data-[highlighted]:bg-destructive/10 data-[highlighted]:text-destructive focus-visible:outline-none data-[highlighted]:outline-none"
                    >
                      <div className="flex h-7 w-7 items-center justify-center rounded-md text-destructive">
                        <LogOut size={16} />
                      </div>
                      <span>{t("accountMenu.logOut")}</span>
                    </DropdownMenu.Item>
                  )}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </SidebarRoot>
  );
}

/**
 * Memoized (plan 45): the shell re-renders on every streamed frame, and the
 * sidebar — every row with its menus and tooltips — used to re-render with it.
 * The shell hands it stable callbacks (useStableHandlers) and a memoized
 * context meter, so it renders when its own data changes.
 */
export default React.memo(ChatSidebar);
