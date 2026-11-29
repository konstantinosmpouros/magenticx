// @vitest-environment happy-dom
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Platform skills in the Skills tab (plan 44): the document skills that ship
 * with mAgenticX and are on for every deep agent.
 *
 * Pinned here:
 * - the contract keeps only safe values (an https upstream link, string
 *   fields), drops nameless rows and parses the detail's files like a user
 *   skill's (path-less entries dropped);
 * - the hook reads the list once, a SKILL.md on demand and once per visit, and
 *   surfaces failures for a retry instead of throwing;
 * - the Skills tab folds them under "Built-in skills · N · always on" at the
 *   foot of your skills; each is Always on with no remove or toggle, opens to
 *   its source, version, licence and file count (the upstream link outside the
 *   toggle button) and a read-only file tree with the selected file beside it;
 * - an agent's Skills tab lists them as always on.
 */

const { api } = vi.hoisted(() => ({
  api: {
    getPlatformSkills: vi.fn(),
    getPlatformSkillDetail: vi.fn(),
    searchCatalogue: vi.fn(),
  },
}));
vi.mock("@/shared/lib/api", () => api);

import { useState } from "react";
import { MemoryRouter } from "react-router-dom";

import { usePlatformSkills } from "@/shared/hooks/usePlatformSkills";
import BuiltInSkills from "@/features/plugins/components/skills_parts/BuiltInSkills";
import SkillsTab from "@/features/plugins/components/SkillsTab";
import { AgentSkills } from "@/features/agents/components/detail/AgentSkills";
import { PlatformSkillDetailSchema, PlatformSkillListSchema } from "@/shared/lib/schemas";
import type { PlatformSkill, SkillsSubView } from "@/shared/lib/types";

const COMMIT = "e4bb5d960d87126ff3b3a8af1a104b7db67560ba";

const skill = (name: string, overrides: Partial<PlatformSkill> = {}): PlatformSkill => ({
  name,
  description: `Work with ${name} files.`,
  licence: "Apache-2.0",
  sourceLabel: "anthropics/skills",
  sourceCommit: COMMIT,
  upstreamUrl: `https://github.com/anthropics/skills/tree/${COMMIT}/skills/${name}`,
  fileCount: 12,
  ...overrides,
});

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.searchCatalogue.mockResolvedValue({
    results: [],
    total: 0,
    limit: 10,
    offset: 0,
    remoteEnabled: true,
  });
});

describe("the contract", () => {
  it("maps the wire rows and drops what it cannot trust", () => {
    const rows = PlatformSkillListSchema.parse([
      {
        name: "pdf",
        description: "PDFs",
        licence: "Apache-2.0",
        source_label: "anthropics/skills",
        source_repo: "https://github.com/anthropics/skills",
        source_commit: COMMIT,
        upstream_url: "javascript:alert(1)",
        file_count: 9,
      },
      { description: "nameless" },
    ]);
    expect(rows).toEqual([
      {
        name: "pdf",
        description: "PDFs",
        licence: "Apache-2.0",
        sourceLabel: "anthropics/skills",
        sourceCommit: COMMIT,
        upstreamUrl: null,
        fileCount: 9,
      },
    ]);
    expect(PlatformSkillListSchema.parse({ not: "a list" })).toEqual([]);
    const detail = PlatformSkillDetailSchema.parse({
      name: "pdf",
      content: "---\nname: pdf\n---\n",
    });
    expect(detail.content).toContain("name: pdf");
    expect(detail.licence).toBeNull();
    expect(detail.files).toEqual([]);
  });

  it("parses the detail's files like a user skill's", () => {
    const detail = PlatformSkillDetailSchema.parse({
      name: "xlsx",
      content: "# xlsx",
      files: [
        { path: "SKILL.md", content: "# xlsx", encoding: "utf-8", size: 6 },
        { path: "assets/logo.png", content: "", encoding: "base64", size: 2048 },
        { content: "no path" },
        null,
      ],
    });
    expect(detail.files).toEqual([
      { path: "SKILL.md", content: "# xlsx", encoding: "utf-8", size: 6 },
      { path: "assets/logo.png", content: "", encoding: "base64", size: 2048 },
    ]);
    expect(PlatformSkillDetailSchema.parse({ name: "x", files: "nope" }).files).toEqual([]);
  });
});

describe("usePlatformSkills", () => {
  it("reads the list once and a SKILL.md once per visit", async () => {
    api.getPlatformSkills.mockResolvedValue([skill("docx"), skill("pdf")]);
    api.getPlatformSkillDetail.mockResolvedValue({ ...skill("pdf"), content: "# pdf" });
    const { result } = renderHook(() => usePlatformSkills());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.skills.map((s) => s.name)).toEqual(["docx", "pdf"]);

    act(() => {
      result.current.loadDetail("pdf");
      result.current.loadDetail("pdf");
    });
    await waitFor(() => expect(result.current.details.pdf?.content).toBe("# pdf"));
    act(() => result.current.loadDetail("pdf"));
    expect(api.getPlatformSkills).toHaveBeenCalledTimes(1);
    expect(api.getPlatformSkillDetail).toHaveBeenCalledTimes(1);
  });

  it("surfaces a failed list for a retry", async () => {
    api.getPlatformSkills
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce([skill("xlsx")]);
    const { result } = renderHook(() => usePlatformSkills());
    await waitFor(() => expect(result.current.error).toBe("down"));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.skills.map((s) => s.name)).toEqual(["xlsx"]));
    expect(result.current.error).toBeNull();
  });

  it("keeps a failed SKILL.md read retryable", async () => {
    api.getPlatformSkills.mockResolvedValue([skill("pdf")]);
    api.getPlatformSkillDetail
      .mockRejectedValueOnce(new Error("nope"))
      .mockResolvedValueOnce({ ...skill("pdf"), content: "# pdf" });
    const { result } = renderHook(() => usePlatformSkills());
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.loadDetail("pdf"));
    await waitFor(() => expect(result.current.detailErrors.pdf).toBe("nope"));
    act(() => result.current.loadDetail("pdf"));
    await waitFor(() => expect(result.current.details.pdf?.content).toBe("# pdf"));
    expect(result.current.detailErrors.pdf).toBeUndefined();
  });
});

describe("BuiltInSkills", () => {
  const state = (overrides = {}) => ({
    skills: [skill("pdf")],
    loading: false,
    error: null,
    retry: vi.fn(),
    details: {},
    detailErrors: {},
    isDetailLoading: () => false,
    loadDetail: vi.fn(),
    ...overrides,
  });
  // The fold is a list item of the skills list.
  const renderFold = (platform: ReturnType<typeof state>) =>
    render(
      <ul>
        <BuiltInSkills platform={platform} />
      </ul>,
    );

  it("folds the built-in skills under one closed row with their count", () => {
    renderFold(state({ skills: [skill("docx"), skill("pdf")] }));
    const fold = screen.getByRole("button", { name: "Built-in skills · 2 · always on" });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("docx")).toBeNull();
    fireEvent.click(fold);
    expect(fold).toHaveAttribute("aria-expanded", "true");
    const list = screen.getByRole("list", { name: "Built-in skills" });
    expect(within(list).getByText("docx")).toBeTruthy();
    expect(within(list).getAllByText("Always on")).toHaveLength(2);
    expect(within(list).queryByRole("button", { name: /remove/i })).toBeNull();
    expect(within(list).queryByRole("switch")).toBeNull();
  });

  it("opens a built-in skill to its provenance and a read-only SKILL.md", () => {
    const loadDetail = vi.fn();
    const { rerender } = renderFold(state({ loadDetail }));
    fireEvent.click(screen.getByRole("button", { name: /built-in skills/i }));
    const toggle = screen.getByRole("button", { name: /pdf/ });
    fireEvent.click(toggle);
    expect(loadDetail).toHaveBeenCalledWith("pdf");
    expect(screen.getByText("anthropics/skills")).toBeTruthy();
    expect(screen.getByText(COMMIT.slice(0, 7))).toBeTruthy();
    expect(screen.getByText("Apache-2.0")).toBeTruthy();
    expect(screen.getByText("12 files")).toBeTruthy();
    // The upstream link is reachable on its own, not nested in the toggle.
    const link = screen.getByRole("link", { name: /view source/i });
    expect(link.getAttribute("href")).toBe(skill("pdf").upstreamUrl);
    expect(link.closest("button")).toBeNull();

    rerender(
      <ul>
        <BuiltInSkills
          platform={state({
            loadDetail,
            details: {
              pdf: { ...skill("pdf"), content: "---\nname: pdf\n---\n# PDF", files: [] },
            },
          })}
        />
      </ul>,
    );
    expect(screen.getByText(/# PDF/)).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("shows the skill's file tree and the selected file beside it", async () => {
    renderFold(
      state({
        skills: [skill("xlsx")],
        details: {
          xlsx: {
            ...skill("xlsx"),
            content: "# xlsx",
            files: [
              { path: "SKILL.md", content: "# xlsx", encoding: "utf-8", size: 6 },
              {
                path: "scripts/recalc.py",
                content: "def recalc(): ...",
                encoding: "utf-8",
                size: 17,
              },
              { path: "scripts/logo.png", content: "", encoding: "base64", size: 2048 },
            ],
          },
        },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /built-in skills/i }));
    fireEvent.click(screen.getByRole("button", { name: /xlsx/ }));
    // The tree: a folder and the files under it, not just SKILL.md.
    expect(screen.getByRole("button", { name: "scripts" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    // SKILL.md is selected first; the pane swaps (with its exit motion) on a click.
    expect(screen.getByText("# xlsx")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "recalc.py" }));
    expect(await screen.findByText("def recalc(): ...")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "logo.png" }));
    expect(await screen.findByText(/Binary asset · 2\.0 KB/)).toBeTruthy();
  });

  it("says when the files are loading and offers a retry when they fail", () => {
    const loadDetail = vi.fn();
    const { rerender } = renderFold(state({ loadDetail }));
    fireEvent.click(screen.getByRole("button", { name: /built-in skills/i }));
    fireEvent.click(screen.getByRole("button", { name: /pdf/ }));
    expect(screen.getByText("Loading files…")).toBeTruthy();
    rerender(
      <ul>
        <BuiltInSkills platform={state({ loadDetail, detailErrors: { pdf: "nope" } })} />
      </ul>,
    );
    expect(screen.getByText("Couldn't load the files.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(loadDetail).toHaveBeenLastCalledWith("pdf");
  });

  it("is left out when the server ships none, and offers a retry on failure", () => {
    const { container, rerender } = renderFold(state({ skills: [] }));
    expect(container.querySelector("li")).toBeNull();

    const retry = vi.fn();
    rerender(
      <ul>
        <BuiltInSkills platform={state({ skills: [], error: "down", retry })} />
      </ul>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Built-in skills" }));
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(retry).toHaveBeenCalled();
  });
});

describe("SkillsTab", () => {
  // The route owns the open page (`?view=`); here a plain state stands in for it.
  function Hosted() {
    const [view, setView] = useState<SkillsSubView>("list");
    return (
      <SkillsTab
        mySkills={[]}
        onRefreshMySkills={vi.fn().mockResolvedValue(undefined)}
        view={view}
        onOpenView={setView}
        onBackToList={() => setView("list")}
      />
    );
  }

  it("opens on your skills with the built-in skills folded below", async () => {
    api.getPlatformSkills.mockResolvedValue([skill("docx"), skill("pdf")]);
    render(<Hosted />);
    expect(screen.getByRole("heading", { name: "Your skills" })).toBeTruthy();
    const fold = await screen.findByRole("button", { name: "Built-in skills · 2 · always on" });
    // Assigning skills lives on each agent's page: no Agent skills entry here.
    expect(screen.queryByRole("button", { name: /agent skills/i })).toBeNull();
    fireEvent.click(fold);
    expect(await screen.findByText("docx")).toBeTruthy();

    // The empty list leads to the catalogue, whose Back returns here.
    fireEvent.click(screen.getAllByRole("button", { name: /browse catalogue/i })[0]);
    expect(await screen.findByRole("heading", { name: "Add from the catalogue" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skills" }));
    expect(await screen.findByRole("heading", { name: "Your skills" })).toBeTruthy();
  });

  it("lists them on an agent's Skills tab as always on, with no switch", async () => {
    api.getPlatformSkills.mockResolvedValue([skill("docx"), skill("pdf")]);
    render(
      <MemoryRouter>
        <AgentSkills
          agentId="a1"
          agentName="Researcher"
          mySkills={[]}
          assignments={{
            selections: {},
            ensureLoaded: vi.fn(async () => {}),
            isLoading: () => false,
            toggleSkill: vi.fn(async () => {}),
            isToggling: () => false,
          }}
          pluginsHref="/plugins"
        />
      </MemoryRouter>,
    );
    const builtIn = await screen.findByRole("region", { name: "Built-in skills" });
    expect(await within(builtIn).findByText("docx")).toBeTruthy();
    expect(within(builtIn).getAllByText("Always on")).toHaveLength(2);
    expect(within(builtIn).queryByRole("switch")).toBeNull();
  });
});
