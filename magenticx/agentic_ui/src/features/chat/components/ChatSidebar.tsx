import * as React from "react";
import {
  ArrowUpRight,
  Bug,
  ChevronRight,
  ChevronsUpDown,
  Cookie,
  FileText,
  HelpCircle,
  Keyboard,
  Languages,
  LifeBuoy,
  LogOut,
  type LucideIcon,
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
import { useTranslation } from "react-i18next";

import type { AccountSummary, UserProfile } from "@/shared/lib/types";
import AccountMenu, { AccountMenuItems } from "@/features/auth/components/AccountMenu";
import { cn } from "@/shared/lib/utils";
import { PluginsIcon } from "@/shared/ui/plugins-icon";
import {
  Sidebar as SidebarRoot,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebar,
} from "@/shared/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { NewChatIcon } from "@/shared/ui/new-chat-icon";
import { AgentsIcon } from "@/shared/ui/agents-icon";
import { BrandLogo } from "@/shared/ui/brand-logo";
import { INTERACTIVE_SURFACE, PRODUCT_NAME, uiLanguageInfo } from "@/shared/lib/consts";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";
import { useSidebarNavFit } from "@/features/chat/hooks/useSidebarNavFit";
import { RADIX_MOTION } from "@/shared/lib/motion/panels";
import { SidebarHistory, type SidebarHistoryData } from "@/features/chat/components/SidebarHistory";
import { SelectedIndicator } from "@/shared/ui/selected-indicator";

// The policies in the Help flyout. The documentation and the page about deleting
// the account are only in the Help window.
type HelpLink = {
  href: string;
  labelKey: `accountMenu.${"terms" | "privacy" | "cookies"}`;
  Icon: LucideIcon;
};
const LEGAL_LINKS: HelpLink[] = [
  { href: "/terms", labelKey: "accountMenu.terms", Icon: FileText },
  { href: "/privacy", labelKey: "accountMenu.privacy", Icon: ShieldCheck },
  { href: "/cookies", labelKey: "accountMenu.cookies", Icon: Cookie },
];

type ChatSidebarProps = SidebarHistoryData & {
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
  /** Open the Plugins page ("/plugins"): your connectors and skills. */
  onOpenPlugins?: () => void;
  /** The page open over the chat, if any — its menu entry is highlighted. */
  activePage?: SidebarPage | null;
  /** Open the settings panel, optionally on a specific section. */
  onOpenSettings: (tab?: string) => void;
  /** Open the small "Edit profile" dialog. */
  onEditProfile: () => void;
  /** Open the dedicated Keyboard Shortcuts panel. */
  onOpenShortcuts: () => void;
  /** Open the dedicated Help panel. */
  onOpenHelp: () => void;
  /** Open the form that reports a bug in the product. */
  onReportProblem?: () => void;
  /** Open the small Language dialog (plan 54). */
  onOpenLanguage?: () => void;
  onLogout: () => void;
  userProfile: UserProfile | null;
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

/** The pages with an entry in the sidebar's top menu. */
type SidebarPage = "automations" | "agents" | "artifacts" | "plugins";

/** One entry of the sidebar's top menu (a row, or an item of its More menu). */
type SidebarNavItem = {
  key: string;
  /** The page it opens, for the active highlight. */
  page: SidebarPage;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  onClick: () => void;
  /** The onboarding tour's anchor. */
  tour: string;
  /** A count badge on the icon (live automation runs). */
  badge?: number;
};

/** A top-menu row: constant px-1.5 lead and full width keep its icon pinned. */
const NAV_ROW = `group/nav relative !flex !h-9 gap-1 items-center !overflow-visible rounded-xl bg-transparent px-1.5 py-0 text-[13px] text-foreground/90 transition-colors [@media(hover:hover)]:${INTERACTIVE_SURFACE}`;

// A page entry (Automations, Agents, …) while its page is open: the highlight is the
// motion span inside it, so the button's own active fill stays off, and the
// label reads as selected like the open conversation's title.
const PAGE_ENTRY_ACTIVE =
  "data-[active=true]:bg-transparent data-[active=true]:font-medium data-[active=true]:text-foreground";
/** The active page's icon takes the theme's colour, on its pill. */
const PAGE_ICON_ACTIVE = "group-data-[active=true]/nav:text-[hsl(var(--primary))]";

function ChatSidebar({
  onTitleClick,
  onNewChat,
  onOpenSearch,
  onOpenAutomations,
  automationsRunningCount = 0,
  onOpenAgents,
  onOpenArtifacts,
  onOpenPlugins,
  activePage = null,
  onOpenSettings,
  onEditProfile,
  onOpenShortcuts,
  onOpenHelp,
  onReportProblem,
  onOpenLanguage,
  onLogout,
  userProfile,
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
  ...history
}: ChatSidebarProps) {
  const { t, i18n } = useTranslation("chat");
  const { isMobile, setOpenMobile, state, toggleSidebar } = useSidebar();
  const isCollapsed = !isMobile && state === "collapsed";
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
  const hiddenActive = hiddenNav.find((item) => item.page === activePage);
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
    const active = activePage === item.page;
    return (
      <SidebarMenuItem key={item.key}>
        <SidebarMenuButton
          size="lg"
          data-tour={item.tour}
          onClick={item.onClick}
          isActive={active}
          aria-current={active ? "page" : undefined}
          className={cn(NAV_ROW, PAGE_ENTRY_ACTIVE)}
          tooltip={item.label}
        >
          {pageHighlight(item.page)}
          <div
            className={cn(
              "relative z-[1] grid size-9 flex-shrink-0 place-items-center",
              PAGE_ICON_ACTIVE,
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

  const {
    isLogoHovered,
    handleSidebarMouseEnter,
    handleSidebarMouseLeave,
    toggleCollapsedOnBlankArea,
  } = sidebarInteractionHook({
    isCollapsed,
    toggleSidebar,
  });

  // A menu or a name field open in the lists.
  const [isHistoryFloating, setIsHistoryFloating] = React.useState(false);
  React.useEffect(() => {
    onFloatingUiStateChange?.(isHistoryFloating || profileMenuOpen);
  }, [onFloatingUiStateChange, isHistoryFloating, profileMenuOpen]);

  // The shell closes what is open here; the lists close their own.
  const lastDismissFloatingUiSignalRef = React.useRef(dismissFloatingUiSignal);
  React.useEffect(() => {
    if (dismissFloatingUiSignal === lastDismissFloatingUiSignalRef.current) return;
    lastDismissFloatingUiSignalRef.current = dismissFloatingUiSignal;
    setProfileMenuOpen(false);
  }, [dismissFloatingUiSignal]);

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

  const helpLink = ({ href, labelKey, Icon }: HelpLink) => (
    <DropdownMenu.Item key={href} asChild>
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none"
      >
        <div className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground">
          <Icon size={16} />
        </div>
        <span>{t(labelKey)}</span>
        {/* Opens in a new tab: say so, to the eye and to a screen reader. */}
        <ArrowUpRight size={14} aria-hidden className="ml-auto text-muted-foreground" />
        <span className="sr-only">{t("accountMenu.opensInNewTab")}</span>
      </a>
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
      {onReportProblem ? (
        <DropdownMenu.Item
          onSelect={() => handleProfileMenuAction(onReportProblem)}
          className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 transition-colors data-[highlighted]:bg-[hsl(var(--hover-surface))] focus-visible:outline-none data-[highlighted]:outline-none"
        >
          <div className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground">
            <Bug size={16} />
          </div>
          <span>{t("accountMenu.reportProblem")}</span>
        </DropdownMenu.Item>
      ) : null}
      <DropdownMenu.Separator className="my-1 h-px bg-border/60" />
      {LEGAL_LINKS.map(helpLink)}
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
              {/* Clear of the two buttons over the row's right end. */}
              <div className={cn("flex min-w-0 flex-col pr-[4.5rem] text-left", RAIL_LABEL)}>
                <span className="truncate text-sm font-semibold text-foreground">{PRODUCT_NAME}</span>
                <span className="truncate text-xs text-muted-foreground">{t("sidebar.workspace")}</span>
              </div>
            </SidebarMenuButton>
            <Tooltip>
              <TooltipTrigger asChild>
                <SidebarMenuAction
                  aria-label={t("sidebar.search")}
                  onClick={handleSearchClick}
                  className={cn(
                    `right-11 top-1.5 size-9 -translate-y-0.5 rounded-md text-foreground [&>svg]:size-[18px] [@media(hover:hover)]:${INTERACTIVE_SURFACE}`,
                    RAIL_LABEL,
                  )}
                >
                  <Search aria-hidden />
                </SidebarMenuAction>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t("sidebar.search")}</TooltipContent>
            </Tooltip>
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
                "group/nav !flex !h-10 items-center gap-1 rounded-xl border border-border/70 bg-background px-[5px] py-0 text-[13px] font-medium text-foreground shadow-sm transition-colors [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))]",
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
                      const active = activePage === item.page;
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

      {/* The lists scroll in their own box, as one (SidebarHistory). */}
      <SidebarContent
        data-tour="history"
        className="flex-1 overflow-hidden pl-3 pr-0 pt-2"
        onClick={toggleCollapsedOnBlankArea}
      >
        {!isCollapsed && (
          <SidebarHistory
            {...history}
            className={RAIL_REVEAL}
            dismissFloatingUiSignal={dismissFloatingUiSignal}
            onFloatingUiChange={setIsHistoryFloating}
          />
        )}
      </SidebarContent>

      <SidebarFooter className="px-2 pb-3 pt-2">
        <SidebarMenu className="!gap-0">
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
