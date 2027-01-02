// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ChatSidebar from "@/features/chat/components/ChatSidebar";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";

/**
 * The sidebar's page entries (plan 44): Search, Automations, Agents and
 * Artifacts. Voice mode left the sidebar — it still starts from the composer
 * button and its shortcut — and Artifacts joined, behaving like Agents: it
 * opens its page and is marked current while that page is open. Plugins
 * (plan 39) sits below Artifacts and above Automations, and behaves the same.
 */

const interaction = () => ({
  isLogoHovered: false,
  handleSidebarMouseEnter: () => {},
  handleSidebarMouseLeave: () => {},
  toggleCollapsedOnBlankArea: () => {},
});

function renderSidebar(props: Partial<React.ComponentProps<typeof ChatSidebar>> = {}) {
  return render(
    <TooltipProvider>
      <SidebarProvider defaultOpen>
        <ChatSidebar
          conversations={[]}
          currentConversationId={null}
          onSelectConversation={() => {}}
          onDeleteConversation={() => {}}
          onLoadMore={() => {}}
          isLoadingMore={false}
          isInitialLoading={false}
          hasMore={false}
          onTitleClick={() => {}}
          onNewChat={() => {}}
          onOpenSearch={() => {}}
          onOpenSettings={() => {}}
          onEditProfile={() => {}}
          onOpenShortcuts={() => {}}
          onOpenHelp={() => {}}
          onLogout={() => {}}
          userProfile={null}
          sidebarInteractionHook={interaction}
          {...props}
        />
      </SidebarProvider>
    </TooltipProvider>,
  );
}

const entry = (name: string) => screen.getByRole("button", { name });

/** The window height the top menu fits itself to (useSidebarNavFit). */
const setWindowHeight = (height: number) =>
  Object.defineProperty(window, "innerHeight", { value: height, configurable: true, writable: true });
const initialHeight = window.innerHeight;

beforeEach(() => {
  localStorage.clear();
  // Tall enough for every entry; the short-window case sets its own.
  setWindowHeight(1200);
});

afterEach(() => {
  setWindowHeight(initialHeight);
});

describe("sidebar page entries", () => {
  it("has no Voice mode entry", () => {
    renderSidebar();
    expect(screen.queryByRole("button", { name: /voice mode/i })).toBeNull();
    expect(screen.queryByText("Voice mode")).toBeNull();
  });

  it("has Search as an icon beside the toggle, then Artifacts, Plugins, Automations and Agents", () => {
    renderSidebar();
    const names = ["Search", "Artifacts", "Plugins", "Automations", "Agents"].map(entry);
    for (let i = 1; i < names.length; i += 1) {
      // DOCUMENT_POSITION_FOLLOWING: each entry comes after the one before it.
      expect(names[i - 1].compareDocumentPosition(names[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.queryByText("Search")).toBeNull();
  });

  it("opens the search from its icon, which only the open rail has", () => {
    const onOpenSearch = vi.fn();
    renderSidebar({ onOpenSearch });
    fireEvent.click(entry("Search"));
    expect(onOpenSearch).toHaveBeenCalledTimes(1);
    const before = screen.getAllByRole("button", { name: "Search" }).length;
    fireEvent.click(screen.getAllByRole("button", { name: "Toggle sidebar" })[0]);
    // The collapsed rail adds none of its own: its icons are the pages.
    expect(screen.queryAllByRole("button", { name: "Search" }).length).toBeLessThanOrEqual(before);
    expect(entry("Agents")).toBeInTheDocument();
  });

  it("opens the Artifacts page", () => {
    const onOpenArtifacts = vi.fn();
    renderSidebar({ onOpenArtifacts });
    fireEvent.click(entry("Artifacts"));
    expect(onOpenArtifacts).toHaveBeenCalledTimes(1);
  });

  it("marks Artifacts current while its page is open, and only then", () => {
    const { unmount } = renderSidebar({ activePage: "artifacts" });
    expect(entry("Artifacts")).toHaveAttribute("aria-current", "page");
    expect(entry("Agents")).not.toHaveAttribute("aria-current");
    unmount();

    renderSidebar({ activePage: "agents" });
    expect(entry("Artifacts")).not.toHaveAttribute("aria-current");
    expect(entry("Agents")).toHaveAttribute("aria-current", "page");
  });

  it("opens the Plugins page and marks it current while it is open", () => {
    const onOpenPlugins = vi.fn();
    const { unmount } = renderSidebar({ onOpenPlugins });
    fireEvent.click(entry("Plugins"));
    expect(onOpenPlugins).toHaveBeenCalledTimes(1);
    expect(entry("Plugins")).not.toHaveAttribute("aria-current");
    unmount();

    renderSidebar({ activePage: "plugins" });
    expect(entry("Plugins")).toHaveAttribute("aria-current", "page");
    expect(entry("Artifacts")).not.toHaveAttribute("aria-current");
  });
});

describe("sidebar top menu on a short window", () => {
  it("moves the bottom entries behind More", async () => {
    setWindowHeight(760);
    const onOpenAgents = vi.fn();
    renderSidebar({ onOpenAgents });
    expect(entry("Artifacts")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Agents" })).toBeNull();
    const more = entry("More pages");
    // A mouse opens a Radix menu on pointerdown.
    fireEvent.pointerDown(more, { button: 0, pointerType: "mouse" });
    const agents = await screen.findByRole("menuitem", { name: "Agents" });
    fireEvent.click(agents);
    expect(onOpenAgents).toHaveBeenCalledTimes(1);
  });

  it("marks More current while a page behind it is open", () => {
    setWindowHeight(760);
    renderSidebar({ activePage: "agents" });
    expect(entry("More pages").getAttribute("data-active")).toBe("true");
  });
});

describe("Report a bug", () => {
  it("is in the profile menu's Help, once", async () => {
    const onReportProblem = vi.fn();
    renderSidebar({ onReportProblem });
    fireEvent.keyDown(screen.getByRole("button", { name: /profile/i }), { key: "Enter" });
    const help = await screen.findByRole("menuitem", { name: "Help" });
    expect(screen.queryByRole("menuitem", { name: /bug/i })).toBeNull();
    help.focus();
    fireEvent.keyDown(help, { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Report a bug" }));
    await waitFor(() => expect(onReportProblem).toHaveBeenCalledOnce());
  });
});
