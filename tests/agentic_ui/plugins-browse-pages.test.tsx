// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Browse's lists (plans 51 and 58): each category shows six rows and "See
 * all" opens its full list. The skill catalogue holds over a thousand, so its
 * full lists and a search are paged to fit the screen, as many rows as the
 * space above the pinned page row holds, the page kept in the URL and reset
 * by a new search, and read from the server (offset). Connectors come whole,
 * so their lists are not paged.
 */

const { api, ws, fitted } = vi.hoisted(() => ({
  fitted: { measure: false },
  api: {
    getMcpServers: vi.fn(),
    getPlatformSkills: vi.fn(),
    searchCatalogue: vi.fn(),
    getCatalogueSkillDetail: vi.fn(),
  },
  ws: { current: {} as Record<string, unknown> },
}));
vi.mock("@/shared/lib/api", () => api);
vi.mock("@/shared/hooks/use-toast", () => ({ toast: vi.fn(), useToast: () => ({ toast: vi.fn(), dismiss: vi.fn() }) }));
vi.mock("@/app/workspaceContext", () => ({ useChatWorkspaceContext: () => ws.current }));
// happy-dom lays nothing out, so the rows that fit are given: 20
// (useFitPageSize's own count is tested below, on a box with set sizes).
vi.mock("@/features/plugins/hooks/useFitPageSize", async (original) => {
  const real = await original<typeof import("@/features/plugins/hooks/useFitPageSize")>();
  return {
    ...real,
    useFitPageSize: (rowHeight: number, minRows: number, content: unknown) =>
      fitted.measure ? real.useFitPageSize(rowHeight, minRows, content) : { ref: () => {}, size: 20 },
  };
});

import type { CatalogueSkill } from "@/shared/lib/types";
import { useFitPageSize } from "@/features/plugins/hooks/useFitPageSize";
import { pageCountOf, pageItems, parsePage } from "@/features/plugins/lib/browse";
import { catalogueEntry, mcpList } from "./fixtures/mcpServers";
import { findRow, queryRow, renderPluginsPage } from "./fixtures/pluginsPage";

const SKILL_TOTAL = 47;

const skill = (index: number, prefix = "claude"): CatalogueSkill => ({
  sourceId: "anthropics",
  sourceLabel: "Anthropic",
  skillId: `${prefix}-skill-${index}`,
  name: `${prefix}-skill-${index}`,
  description: `Skill number ${index}`,
  category: "dev",
  section: prefix === "claude" ? "developer" : prefix,
  licence: null,
  commit: null,
  upstreamUrl: null,
});

/**
 * The catalogue search: `total` matches, served a page at a time like the
 * bridge does; a section's skills are named after it (`developer-skill-3`).
 */
function serveSkills(total: number) {
  api.searchCatalogue.mockImplementation(
    (_q: string, { limit, offset = 0, section }: { limit: number; offset?: number; section?: string | null }) =>
    Promise.resolve({
      results: Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) =>
        skill(offset + i + 1, section ?? "claude"),
      ),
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


beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.getPlatformSkills.mockResolvedValue([]);
  api.getMcpServers.mockResolvedValue(mcpList());
  serveSkills(SKILL_TOTAL);
  api.getCatalogueSkillDetail.mockReturnValue(new Promise(() => {}));
  Element.prototype.scrollIntoView = vi.fn();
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

describe("the Skills tab", () => {
  it("pages a skills search on the server and keeps the page in the URL", async () => {
    renderPluginsPage("/plugins?q=claude&kind=skill", ws);
    const nav = await screen.findByRole("navigation", { name: "Browse pages" });
    expect(await screen.findByText("claude-skill-20")).toBeTruthy();
    expect(screen.queryByText("claude-skill-21")).toBeNull();
    expect(screen.getByRole("heading", { name: "Browse 47" })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "Page 1" }).getAttribute("aria-current")).toBe("page");
    expect((within(nav).getByRole("button", { name: "Previous page" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(within(nav).getByRole("button", { name: "Page 3" }));
    expect(where()).toBe("/plugins?q=claude&kind=skill&page=3");
    expect(await screen.findByText("claude-skill-47")).toBeTruthy();
    expect(api.searchCatalogue).toHaveBeenLastCalledWith("claude", expect.objectContaining({ limit: 20, offset: 40 }));
    expect((within(nav).getByRole("button", { name: "Next page" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the sections with six rows each, and pages a section's full list on the server", async () => {
    renderPluginsPage("/plugins?kind=skill", ws);
    const section = await screen.findByRole("region", { name: "Developer tools" });
    expect(within(section).getAllByRole("article")).toHaveLength(6);
    for (const title of ["New & noteworthy", "AI & GPU", "Business & marketing", "Productivity & research", "Documents & content", "Security"]) {
      expect(screen.getByRole("region", { name: title })).toBeTruthy();
    }
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(api.searchCatalogue).toHaveBeenCalledWith("", expect.objectContaining({ limit: 12, section: "security" }));

    fireEvent.click(within(section).getByRole("button", { name: /^See all 47/ }));
    expect(where()).toBe("/plugins?kind=skill&section=developer");
    expect(await screen.findByRole("heading", { name: "Developer tools 47" })).toBeTruthy();
    const nav = await screen.findByRole("navigation", { name: "Developer tools pages" });
    expect(await screen.findByText("developer-skill-20")).toBeTruthy();
    fireEvent.click(within(nav).getByRole("button", { name: "Next page" }));
    expect(where()).toBe("/plugins?kind=skill&section=developer&page=2");
    expect(await screen.findByText("developer-skill-21")).toBeTruthy();
    expect(api.searchCatalogue).toHaveBeenLastCalledWith(
      "",
      expect.objectContaining({ limit: 20, offset: 20, section: "developer" }),
    );
  });

  it("goes back to page 1 when the search changes", async () => {
    renderPluginsPage("/plugins?q=claude&kind=skill&page=2", ws);
    expect(await screen.findByText("claude-skill-21")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search plugins"), { target: { value: "claudes" } });
    expect(where()).toBe("/plugins?q=claudes&kind=skill");
  });

  it("moves a page past the end to the last page", async () => {
    renderPluginsPage("/plugins?kind=skill&section=developer&page=9", ws);
    await waitFor(() => expect(where()).toBe("/plugins?kind=skill&section=developer&page=3"));
  });

  it("opens a skill's page from its row, with its source", async () => {
    renderPluginsPage("/plugins?kind=skill", ws);
    fireEvent.click(within(await findRow("security-skill-3")).getByRole("button", { name: "security-skill-3" }));
    expect(where()).toBe("/plugins/skill/security-skill-3?source=anthropics");
  });
});

describe("the Connectors tab", () => {
  it("shows six rows a category, and all of them, unpaged, behind See all", async () => {
    api.getMcpServers.mockResolvedValue(manyServers(30));
    renderPluginsPage("/plugins", ws);
    const section = await screen.findByRole("region", { name: "Developer tools" });
    expect(within(section).getAllByRole("article")).toHaveLength(6);

    fireEvent.click(within(section).getByRole("button", { name: /^See all 30/ }));
    expect(where()).toBe("/plugins?section=dev");
    expect(await findRow("Server 30")).toBeTruthy();
    expect(screen.getAllByRole("article")).toHaveLength(30);
    expect(screen.queryByRole("navigation")).toBeNull();
    // The way back is the tab's name, and it is a step in history.
    fireEvent.click(screen.getByRole("button", { name: "Connectors" }));
    expect(where()).toBe("/plugins");
    expect(queryRow("Server 30")).toBeNull();
  });

  it("offers no See all where everything is already shown", async () => {
    renderPluginsPage("/plugins", ws);
    await screen.findByRole("region", { name: "Developer tools" });
    expect(screen.queryByRole("button", { name: /^See all/ })).toBeNull();
  });

  it("narrows to what a search finds, counting each tab", async () => {
    api.getMcpServers.mockResolvedValue(manyServers(30));
    renderPluginsPage("/plugins?q=Server 2", ws);
    // Server 2 and Server 20–29.
    expect(await screen.findByRole("heading", { name: "Browse 11" })).toBeTruthy();
    await waitFor(() => expect(within(screen.getByRole("tab", { name: /^Connectors/ })).getByText("11")).toBeTruthy());
    await waitFor(() => expect(within(screen.getByRole("tab", { name: /^Skills/ })).getByText("47")).toBeTruthy());
  });

  it("ends with what is coming: a page to read where only our app is missing", async () => {
    const list = mcpList();
    const gmail = catalogueEntry({ id: "gmail", name: "Gmail", authType: "oauth", category: "comms", available: false });
    api.getMcpServers.mockResolvedValue({ ...list, catalogue: [...list.catalogue, gmail] });
    renderPluginsPage("/plugins", ws);
    const later = await screen.findByRole("region", { name: "Coming later" });
    expect(within(later).getAllByRole("listitem").map((item) => item.textContent)).toEqual([expect.stringContaining("Gmail")]);
    expect(screen.queryByRole("article", { name: "Gmail" })).toBeNull();
    fireEvent.click(within(later).getByRole("button", { name: /Gmail/ }));
    expect(await screen.findByRole("heading", { level: 2, name: "Gmail" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  });

  it("says nothing is coming when every service listed can be connected", async () => {
    renderPluginsPage("/plugins", ws);
    expect(await screen.findByRole("heading", { level: 2, name: "Browse" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Coming later" })).toBeNull();
  });
});

describe("the rows that fit", () => {
  /** A box of the given height holding a list of rows of the given height, in `columns` columns. */
  function Box({ height, row, columns, minRows }: { height: number; row: number; columns: number; minRows: number }) {
    const { ref, size } = useFitPageSize<HTMLDivElement>(58, minRows, null);
    return (
      <div
        data-sized=""
        ref={(node) => {
          if (node) Object.defineProperty(node, "clientHeight", { configurable: true, value: height });
          ref(node);
        }}
      >
        <ul style={{ display: "grid", gridTemplateColumns: Array(columns).fill("1fr").join(" "), rowGap: "12px" }}>
          {[0, 1, 2].map((i) => (
            <li
              key={i}
              ref={(node) => {
                if (node) node.getBoundingClientRect = () => ({ height: row }) as DOMRect;
              }}
            />
          ))}
        </ul>
        <output data-testid="size">{size}</output>
      </div>
    );
  }

  it("counts whole rows that fit, times the columns, never fewer than the minimum", () => {
    fitted.measure = true;
    try {
      const { unmount } = render(<Box height={700} row={185} columns={3} minRows={1} />);
      // (700 + 12) / (185 + 12) = 3.6 → 3 rows of 3.
      expect(screen.getByTestId("size").textContent).toBe("9");
      unmount();
      render(<Box height={120} row={67} columns={1} minRows={5} />);
      expect(screen.getByTestId("size").textContent).toBe("5");
    } finally {
      fitted.measure = false;
    }
  });
});
