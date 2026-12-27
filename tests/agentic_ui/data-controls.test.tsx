// @vitest-environment happy-dom
import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Settings → Data controls: the three rows, and the two pages behind them.
 *
 * Pinned: a month loads its rows only once it is open; a chat taken back and a
 * link revoked leave their lists; a link that ended offers no actions; a choice
 * for auto-archive that was not saved goes back.
 */

const { api, toast } = vi.hoisted(() => ({
  api: {
    getArchivedMonths: vi.fn(),
    getArchivedConversations: vi.fn(),
    getShareMonths: vi.fn(),
    getSharedConversationLinks: vi.fn(),
    getAutoArchive: vi.fn(),
    saveAutoArchive: vi.fn(),
    getExportStatus: vi.fn(() => new Promise(() => {})),
  },
  toast: vi.fn(),
}));
vi.mock("@/shared/lib/api", () => api);
vi.mock("@/shared/hooks/use-toast", () => ({ toast, useToast: () => ({ toast, dismiss: vi.fn() }) }));
vi.mock("@/features/settings/components/profile_parts/ExportDataCard", () => ({ ExportDataCard: () => null }));

import DataControlsTab from "@/features/settings/components/profile_parts/DataControlsTab";
import { useAutoArchive } from "@/features/settings/hooks/useAutoArchive";
import { PanelHeaderContext, type PanelHeader } from "@/features/settings/panel-header-context";
import { TooltipProvider } from "@/shared/ui/tooltip";

const chat = (id: string, title: string) => ({
  id, title, agent: { id: "a", name: "Omni" }, archivedAt: new Date("2026-12-21T10:00:00Z"), updated_at: new Date(),
});
const link = (id: string, title: string, status = "active") => ({
  id, title, status, shareUrl: `/share/${id}`, conversationId: "c", shareMode: "full",
  expiresAt: new Date("2027-01-19T10:00:00Z"), createdAt: new Date("2026-12-05T10:00:00Z"),
});
const MONTHS = [{ month: "2026-12", count: 2 }, { month: "2026-11", count: 31 }];

const handlers = {
  onSelectArchivedConversation: vi.fn(),
  onUnarchiveConversation: vi.fn(() => Promise.resolve()),
  onSelectSharedConversation: vi.fn(),
  onRevokeSharedConversation: vi.fn(() => Promise.resolve()),
};

/** The tab inside a stand-in for the panel, whose header the pages publish to. */
function Panel() {
  const [header, setHeader] = useState<PanelHeader | null>(null);
  const [store] = useState({ setHeader });
  return (
    <PanelHeaderContext.Provider value={store}>
      <header>
        {header?.title} {header?.description} <button onClick={header?.onBack}>Back</button>
      </header>
      <DataControlsTab userId="u-1" {...handlers} />
    </PanelHeaderContext.Provider>
  );
}

const wrap = (children: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider>{children}</TooltipProvider>
    </QueryClientProvider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  api.getArchivedMonths.mockResolvedValue({ total: 33, months: MONTHS });
  api.getArchivedConversations.mockResolvedValue([chat("c1", "Trip to Rome"), chat("c2", "Speech")]);
  api.getShareMonths.mockResolvedValue({
    activeTotal: 1, endedTotal: 1, active: [{ month: "2026-12", count: 1 }], ended: [{ month: "2026-10", count: 1 }],
  });
  api.getSharedConversationLinks.mockImplementation(async (_user: string, { state }: { state: string }) =>
    state === "active" ? [link("s1", "Rental contract")] : [link("s2", "Old notes", "revoked")]);
  api.getAutoArchive.mockResolvedValue(1);
});

describe("Settings → Data controls", () => {
  it("shows the counts and when unused chats are archived", async () => {
    wrap(<Panel />);
    expect(await screen.findByText("33 chats")).toBeInTheDocument();
    expect(await screen.findByText("1 active link")).toBeInTheDocument();
    expect(await screen.findByRole("combobox", { name: "Auto-archive" })).toHaveTextContent("After 1 month");
  });

  it("opens the newest month and loads another only when it is unfolded", async () => {
    wrap(<Panel />);
    fireEvent.click(await screen.findByRole("button", { name: /Archived chats/ }));
    expect(await screen.findByText("Trip to Rome")).toBeInTheDocument();
    expect(screen.getByRole("banner")).toHaveTextContent("Archived chats 33 chats, hidden from the sidebar.");
    expect(api.getArchivedConversations).toHaveBeenCalledTimes(1);

    const november = screen.getByRole("button", { name: /November 2026/ });
    expect(november).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(november);
    await waitFor(() =>
      expect(api.getArchivedConversations).toHaveBeenLastCalledWith("u-1", { month: "2026-11", query: "", page: 1, size: 20 }));

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByText("33 chats")).toBeInTheDocument();
  });

  it("takes a chat back and drops it from the list", async () => {
    wrap(<Panel />);
    fireEvent.click(await screen.findByRole("button", { name: /Archived chats/ }));
    await screen.findByText("Trip to Rome");
    api.getArchivedMonths.mockResolvedValue({ total: 1, months: [{ month: "2026-12", count: 1 }] });
    api.getArchivedConversations.mockResolvedValue([chat("c2", "Speech")]);
    fireEvent.click(screen.getAllByRole("button", { name: "Unarchive" })[0]);
    await waitFor(() => expect(screen.queryByText("Trip to Rome")).toBeNull());
    expect(handlers.onUnarchiveConversation).toHaveBeenCalledWith(expect.objectContaining({ id: "c1" }));
    expect(screen.getByText("Speech")).toBeInTheDocument();
  });

  it("searches by title and says when nothing matches", async () => {
    wrap(<Panel />);
    fireEvent.click(await screen.findByRole("button", { name: /Archived chats/ }));
    await screen.findByText("Trip to Rome");
    api.getArchivedMonths.mockResolvedValue({ total: 0, months: [] });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search archived chats" }), { target: { value: " zzz " } });
    expect(await screen.findByText("Nothing with that title.")).toBeInTheDocument();
    expect(api.getArchivedMonths).toHaveBeenLastCalledWith("u-1", "zzz");
  });

  it("offers actions on active links only", async () => {
    wrap(<Panel />);
    fireEvent.click(await screen.findByRole("button", { name: /Shared links/ }));
    const row = (await screen.findByText("Rental contract")).closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(handlers.onRevokeSharedConversation).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "Ended 1" }));
    const ended = (await screen.findByText("Old notes")).closest("li")!;
    expect(ended).toHaveTextContent("Full chat · revoked");
    expect(within(ended).getAllByRole("button")).toHaveLength(1);
  });

  it("puts the choice back when it was not saved", async () => {
    api.saveAutoArchive.mockRejectedValue(new Error("down"));
    function Probe() {
      const { months, change } = useAutoArchive("u-1");
      return <button onClick={() => change(6)}>{`months ${months}`}</button>;
    }
    wrap(<Probe />);
    fireEvent.click(await screen.findByText("months 1"));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(screen.getByText("months 1")).toBeInTheDocument();
  });
});
