import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import {
  Bell,
  Cable,
  Database,
  Gauge,
  HardDrive,
  KeyRound,
  Palette,
  Shield,
  SlidersHorizontal,
  Telescope,
  User,
  Waves,
  type LucideProps,
} from "lucide-react";
import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";

import { ScrollArea } from "@/shared/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { cn } from "@/shared/lib/utils";
import { BrandLogo } from "@/shared/ui/brand-logo";
import { MOBILE_PROFILE_NAV_BREAKPOINT, PRODUCT_NAME } from "@/shared/lib/consts";

type NavItem = {
  id: string;
  /** A "settings" catalogue key, resolved at render. */
  label: ParseKeys<"settings">;
  icon: ComponentType<LucideProps>;
};

/**
 * The settings taxonomy mirrors ChatGPT's left-nav section list (minus the
 * consumer-only sections that have no meaning here; not-yet-built sections
 * render a ComingSoon page). What used to be the "Workspace" group left
 * Settings for pages of their own, reached from the chat sidebar: Agents
 * (/agents) and Plugins (/plugins — Skills and MCP servers; plan 39).
 * Shortcuts and Help are NOT settings sections — they open as dedicated panels
 * from the sidebar profile menu — and logout lives only in that menu.
 */
export const NAV_ITEMS: readonly NavItem[] = [
  { id: "general", label: "sections.general.title", icon: SlidersHorizontal },
  { id: "notifications", label: "sections.notifications.title", icon: Bell },
  { id: "personalization", label: "sections.personalization.title", icon: Palette },
  { id: "voice", label: "sections.voice.title", icon: Waves },
  // Plan 06: Deep research's source policy and defaults.
  { id: "research", label: "sections.research.title", icon: Telescope },
  { id: "usage", label: "sections.usage.title", icon: Gauge },
  { id: "data-controls", label: "sections.dataControls.title", icon: Database },
  { id: "storage", label: "sections.storage.title", icon: HardDrive },
  { id: "safety", label: "sections.safety.title", icon: Shield },
  { id: "security", label: "sections.security.title", icon: KeyRound },
  // Plan 47: the user's own model keys and which providers are on.
  { id: "providers", label: "sections.providers.title", icon: Cable },
  { id: "account", label: "sections.account.title", icon: User },
] as const;

/**
 * Vertical rails scroll inside a ScrollArea; the mobile strip must NOT — Radix
 * ScrollArea wraps its content in a `display:table` div that ignores `min-w-0`
 * and grows to the strip's full content width, spilling the nav (and its
 * scrollbar) under the panel's close button. The strip scrolls itself
 * horizontally, so on mobile the children render bare.
 */
const RailWrapper = ({ mobile, children }: { mobile: boolean; children: ReactNode }) =>
  mobile ? (
    <>{children}</>
  ) : (
    // The standard scrollbar every ScrollArea wears. It overlays the viewport's
    // right edge, so the area reaches into the aside's 10px gutter (-mr-2.5)
    // and the rail's content pads back by the same amount (pr-2.5 below): the
    // bar sits in the gutter beside the pills, and the pills — expanded or in
    // the collapsed icon rail — stay exactly where they were. (A bar shifted
    // outside the area instead is clipped by its overflow-hidden root.)
    <ScrollArea className="-mr-2.5 min-h-0 flex-1">{children}</ScrollArea>
  );

type ProfileSidebarProps = {
  normalizedActiveTab: string;
  setActiveTab: (tabId: string) => void;
};

export default function ProfileSidebar({ normalizedActiveTab, setActiveTab }: ProfileSidebarProps) {
  const { t } = useTranslation("settings");
  const [openNavTooltipId, setOpenNavTooltipId] = useState<string | null>(null);
  const navTooltipClickSuppressedUntilRef = useRef(0);
  const [navCollapsed, setNavCollapsed] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth < 960 : false,
  );
  const [mobileProfileNav, setMobileProfileNav] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth < MOBILE_PROFILE_NAV_BREAKPOINT : false,
  );

  useEffect(() => {
    const handleResize = () => {
      if (typeof window === "undefined") return;
      setOpenNavTooltipId(null);
      setNavCollapsed(window.innerWidth < 960);
      setMobileProfileNav(window.innerWidth < MOBILE_PROFILE_NAV_BREAKPOINT);
    };

    handleResize();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    setOpenNavTooltipId(null);
  }, [navCollapsed]);

  const suppressCollapsedNavTooltip = () => {
    navTooltipClickSuppressedUntilRef.current = Date.now() + 350;
    setOpenNavTooltipId(null);
  };
  const canOpenCollapsedNavTooltip = () => Date.now() > navTooltipClickSuppressedUntilRef.current;

  const renderNavItem = (item: NavItem) => {
    const label = t(item.label);
    const isActive = normalizedActiveTab === item.id;
    const Icon = item.icon;

    return (
      <Tooltip
        key={item.id}
        delayDuration={0}
        open={navCollapsed ? openNavTooltipId === item.id : false}
        onOpenChange={(nextOpen) => {
          if (!navCollapsed) return;
          if (nextOpen && !canOpenCollapsedNavTooltip()) return;
          setOpenNavTooltipId(nextOpen ? item.id : null);
        }}
      >
        <TooltipTrigger asChild>
          <button
            type="button"
            onPointerDown={() => {
              if (navCollapsed) suppressCollapsedNavTooltip();
            }}
            onClick={() => {
              if (navCollapsed) suppressCollapsedNavTooltip();
              setActiveTab(item.id);
            }}
            onMouseEnter={() => {
              if (navCollapsed && canOpenCollapsedNavTooltip()) {
                setOpenNavTooltipId(item.id);
              }
            }}
            onMouseLeave={() => {
              setOpenNavTooltipId((prev) => (prev === item.id ? null : prev));
            }}
            onBlur={() => {
              setOpenNavTooltipId((prev) => (prev === item.id ? null : prev));
            }}
            className={cn(
              // Identical geometry expanded AND collapsed (grid + px-2): the
              // icon column never moves — collapsing only hides the label, so
              // the icons read as frozen in place, like the main app sidebar.
              // gap-0 when collapsed: with the label gone, the leftover column
              // gap would push the button's min-content past the 2.75rem rail
              // (ScrollArea's display:table wrapper grows to min-content) and
              // clip the active pill on the right.
              "group grid h-9 w-full grid-cols-[auto,1fr] items-center overflow-hidden rounded-xl px-2 py-1 text-left font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/35",
              navCollapsed ? "gap-0" : "gap-2",
              "max-[639px]:flex max-[639px]:h-11 max-[639px]:w-auto max-[639px]:flex-none max-[639px]:gap-1 max-[639px]:overflow-visible max-[639px]:px-1.5",
              // Simple, instant selection: a static background on the active
              // row — identical in the left rail and the mobile strip.
              isActive
                ? "bg-white/[0.09] text-white"
                : "text-white/55 hover:bg-white/[0.05] hover:text-white focus-visible:bg-white/[0.05] focus-visible:text-white",
            )}
            aria-label={label}
            aria-current={isActive ? "page" : undefined}
          >
            <div className="flex h-7 w-7 items-center justify-center rounded-lg max-[639px]:h-6 max-[639px]:w-6">
              <Icon size={mobileProfileNav ? 15 : 17} />
            </div>
            {navCollapsed ? (
              <span className="sr-only min-w-0 whitespace-nowrap text-[11px] font-semibold uppercase tracking-[0.12em] max-[639px]:not-sr-only max-[639px]:relative max-[639px]:text-[10px] max-[639px]:tracking-[0.1em]">
                {label}
              </span>
            ) : (
              <span className="min-w-0 whitespace-nowrap text-[11px] font-semibold uppercase tracking-[0.12em]">
                {label}
              </span>
            )}
          </button>
        </TooltipTrigger>
        {navCollapsed ? (
          <TooltipContent
            side={mobileProfileNav ? "bottom" : "right"}
            sideOffset={10}
            className="z-[80] whitespace-nowrap px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.14em]"
          >
            {label}
          </TooltipContent>
        ) : null}
      </Tooltip>
    );
  };

  return (
    <aside
      className={cn(
        // px-2.5 is constant across states: aside 0.625rem + button px-2 0.5rem
        // puts the 1.75rem icon box at 1.125rem — exactly (4rem − 1.75rem)/2 in
        // the collapsed w-16 rail. Icons stay frozen in place; only width moves.
        "relative flex h-full flex-col border-r border-white/10 bg-white/[0.02] px-2.5 py-4 transition-[width] duration-300 ease-in-out max-[639px]:h-auto max-[639px]:w-full max-[639px]:flex-none max-[639px]:border-b max-[639px]:border-white/10 max-[639px]:border-r-0 max-[639px]:py-2 max-[639px]:pl-3 max-[639px]:pr-16",
        navCollapsed ? "w-16" : "w-60",
      )}
    >
      {/* Fixed brand header — OUTSIDE the scroll region so it never scrolls
                away, and constant-height in both rail states so the nav below never
                shifts vertically. pl-0.5 makes the logo lead 0.75rem — exactly
                (4rem − 2.5rem logo box)/2 — so the mark is frozen in place AND
                centered when the rail collapses; only the text fades out. */}
      <div className="mb-3 flex shrink-0 items-center gap-3 pl-0.5 max-[639px]:hidden">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-white/15 bg-gradient-to-br from-white/10 via-transparent to-transparent">
          {/* The settings shell is dark in every theme (PremiumModalShell). */}
          <BrandLogo
            on="dark"
            animated="gentle"
            label={t("panel.brandMark", { product: PRODUCT_NAME })}
            className="h-7 w-7 drop-shadow-[0_4px_12px_rgba(255,0,123,0.45)]"
          />
        </div>
        <div
          className={cn(
            "min-w-0 overflow-hidden transition-opacity duration-200",
            navCollapsed ? "w-0 opacity-0" : "opacity-100",
          )}
        >
          <h2 className="truncate text-sm font-semibold tracking-tight text-white">{t("panel.title")}</h2>
          <p className="whitespace-nowrap text-[10px] uppercase tracking-[0.2em] text-white/40">
            {PRODUCT_NAME}
          </p>
        </div>
      </div>

      <RailWrapper mobile={mobileProfileNav}>
        <div className="flex h-full flex-col pr-2.5 max-[639px]:h-auto max-[639px]:min-w-0 max-[639px]:flex-row max-[639px]:items-center max-[639px]:gap-1.5 max-[639px]:pr-0">
          <nav
            className={cn(
              // Mobile: one horizontal, scrollable strip (no wrapping) with a
              // thin scrollbar — keeps the top rail short on small screens.
              "flex flex-1 flex-col items-stretch justify-start gap-0.5 pt-0",
              "max-[639px]:min-w-0 max-[639px]:flex-row max-[639px]:flex-nowrap max-[639px]:items-center max-[639px]:gap-1 max-[639px]:overflow-x-auto max-[639px]:pb-1",
            )}
          >
            {NAV_ITEMS.map(renderNavItem)}
          </nav>
        </div>
      </RailWrapper>
    </aside>
  );
}
