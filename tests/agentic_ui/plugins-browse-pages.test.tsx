// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Browse's pages (plan 51): a kind listed alone (a Type filter, "Show all",
 * or a search only one kind answers) is paged under the list, the page kept
 * in the URL and reset by a new search or filter; skills page on the server
 * (offset), MCP cards in whole pages here. Both kinds on the page keep their
 * short shelves with "Show all".
 */

const { api, ws } = vi.hoisted(() => ({
  api: {
    getMcpServers: vi.fn(),
    getPlatformSkills: vi.fn(),
    searchCatalogue: vi.fn(),
  },
  ws: { current: {} as Record<string, unknown> },
}));
vi.mock("@/shared/lib/api", () => api);
vi.mock("@/shared/hooks/use-toast", () => ({ toast: vi.fn(), useToast: () => ({ toast: vi.fn(), dismiss: vi.fn() }) }));
vi.mock("@/app/workspaceContext", () => ({ useChatWorkspaceContext: () => ws.current }));

import type { CatalogueSkill } from "@/shared/lib/types";
import { pageCountOf, pageItems, parsePage } from "@/features/plugins/lib/browse";
import { catalogueEntry, mcpList } from "./fixtures/mcpServers";
import { renderPluginsPage } from "./fixtures/pluginsPage";

const SKILL_TOTAL = 47;

const skill = (index: number): CatalogueSkill => ({
  sourceId: "anthropics",
  sourceLabel: "Anthropic",
  skillId: `claude-skill-${index}`,
  name: `claude-skill-${index}`,
  description: `Skill number ${index}`,
  category: "dev",
  licence: null,
  commit: null,
  upstreamUrl: null,
});

/** The catalogue search: `total` matches, served a page at a time like the bridge does. */
function serveSkills(total: number) {
  api.searchCatalogue.mockImplementation((_q: string, { limit, offset = 0 }: { limit: number; offset?: number }) =>
    Promise.resolve({
      results: Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => skill(offset + i + 1)),
      total,
      limit,
      offset,
      remoteEnabled: true,
    }),
  );
}

const manyServers = (count: number) =>
  mcpList({
    catalogue: Array.from({ length: count }, (_, i) => catalogueEntry({ id: `srv${i + 1}`, name: `Server ${i + 1}` })),
  });

const where = () => screen.getByTestId("where").textContent;

let scrolled: ReturnType<typeof vi.fn>;

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.getPlatformSkills.mockResolvedValue([]);
  api.getMcpServers.mockResolvedValue(mcpList());
  serveSkills(SKILL_TOTAL);
  scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled as unknown as Element["scrollIntoView"];
});

describe("paging helpers", () => {
  it("reads the page from the URL, anything odd as page 1", () => {
    expect(parsePage(new URLSearchParams("page=3"))).toBe(3);
    expect(parsePage(new URLSearchParams("page=0"))).toBe(1);
    expect(parsePage(new URLSearchParams("page=x"))).toBe(1);
    expect(parsePage(new URLSearchParams(""))).toBe(1);
    expect(pageCountOf(0, 20)).toBe(1);
    expect(pageCountOf(47, 20)).toBe(3);
  });

  it("draws every page up to seven, then seven slots with gaps", () => {
    expect(pageItems(1, 3)).toEqual([1, 2, 3]);
    expect(pageItems(1, 10)).toEqual([1, 2, 3, 4, 5, "gap", 10]);
    expect(pageItems(5, 10)).toEqual([1, "gap", 4, 5, 6, "gap", 10]);
    expect(pageItems(10, 10)).toEqual([1, "gap", 6, 7, 8, 9, 10]);
  });
});

describe("skills listed alone", () => {
  it("pages a skills search on the server, keeps the page in the URL and scrolls to the list", async () => {
    renderPluginsPage("/plugins?q=claude&kind=skill", ws);
    const nav = await screen.findByRole("navigation", { name: "Skills pages" });
    expect(await screen.findByText("claude-skill-20")).toBeTruthy();
    expect(screen.queryByText("claude-skill-21")).toBeNull();
    expect(within(nav).getByRole("button", { name: "Page 1" }).getAttribute("aria-current")).toBe("page");
    expect((within(nav).getByRole("button", { name: "Previous page" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/more$/)).toBeNull();

    fireEvent.click(within(nav).getByRole("button", { name: "Page 3" }));
    expect(where()).toBe("/plugins?q=claude&kind=skill&page=3");
    expect(await screen.findByText("claude-skill-47")).toBeTruthy();
    expect(api.searchCatalogue).toHaveBeenLastCalledWith("claude", expect.objectContaining({ limit: 20, offset: 40 }));
    expect(scrolled).toHaveBeenCalled();
    expect((within(nav).getByRole("button", { name: "Next page" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("pages a search only skills answer, with no Type filter", async () => {
    renderPluginsPage("/plugins?q=claude&page=2", ws);
    expect(await screen.findByText("claude-skill-21")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Skills pages" })).toBeTruthy();
  });

  it("goes back to page 1 when the search changes", async () => {
    renderPluginsPage("/plugins?q=claude&kind=skill&page=2", ws);
    expect(await screen.findByText("claude-skill-21")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search the catalogue"), { target: { value: "claudes" } });
    expect(where()).toBe("/plugins?q=claudes&kind=skill");
  });

  it("moves a page past the end to the last page", async () => {
    renderPluginsPage("/plugins?kind=skill&page=9", ws);
    await waitFor(() => expect(where()).toBe("/plugins?kind=skill&page=3"));
  });
});

describe("MCP servers listed alone", () => {
  it("pages Show all in whole pages of cards", async () => {
    api.getMcpServers.mockResolvedValue(manyServers(30));
    renderPluginsPage("/plugins", ws);
    expect(await screen.findByRole("article", { name: "Server 9" })).toBeTruthy();
    expect(screen.queryByRole("article", { name: "Server 10" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "MCP servers pages" })).toBeNull();

    const section = screen.getByRole("region", { name: "MCP servers" });
    fireEvent.click(within(section).getByRole("button", { name: /Show all/ }));
    expect(where()).toBe("/plugins?kind=mcp");
    expect(await screen.findByRole("article", { name: "Server 12" })).toBeTruthy();
    expect(screen.queryByRole("article", { name: "Server 13" })).toBeNull();

    const nav = screen.getByRole("navigation", { name: "MCP servers pages" });
    fireEvent.click(within(nav).getByRole("button", { name: "Next page" }));
    expect(where()).toBe("/plugins?kind=mcp&page=2");
    expect(await screen.findByRole("article", { name: "Server 13" })).toBeTruthy();
    expect(screen.queryByRole("article", { name: "Server 12" })).toBeNull();
  });
});

describe("both kinds on the page", () => {
  it("keeps short shelves with Show all on a search both kinds answer", async () => {
    api.getMcpServers.mockResolvedValue(
      mcpList({ catalogue: [catalogueEntry({ id: "claude-tools", name: "Claude tools" })] }),
    );
    renderPluginsPage("/plugins?q=claude", ws);
    expect(await screen.findByText("claude-skill-5")).toBeTruthy();
    expect(screen.queryByText("claude-skill-6")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Skills pages" })).toBeNull();
    fireEvent.click(within(screen.getByRole("region", { name: "Skills" })).getByRole("button", { name: /Show all/ }));
    expect(where()).toBe("/plugins?q=claude&kind=skill");
  });
});
