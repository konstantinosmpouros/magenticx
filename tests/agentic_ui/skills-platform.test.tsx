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
 * Platform skills on the Plugins page (plan 44): the document skills and the
 * workflow skill that ship with mAgenticX and are on for every deep agent.
 *
 * Pinned here:
 * - the contract keeps only safe values (an https upstream link, string
 *   fields), drops nameless rows and parses the detail's files like a user
 *   skill's (path-less entries dropped);
 * - the hook reads the list once, a SKILL.md on demand and once per visit, and
 *   surfaces failures for a retry instead of throwing;
 * - they are among "Your skills" by the names people use ("Word documents"),
 *   each with a page of its own: Always on, its source and files, no remove
 *   and no switch;
 * - an agent's Skills tab lists them as always on.
 */

const { api, ws } = vi.hoisted(() => ({
  api: {
    getMcpServers: vi.fn(),
    getPlatformSkills: vi.fn(),
    getPlatformSkillDetail: vi.fn(),
    searchCatalogue: vi.fn(),
  },
  ws: { current: {} as Record<string, unknown> },
}));
vi.mock("@/shared/lib/api", () => api);
vi.mock("@/app/workspaceContext", () => ({ useChatWorkspaceContext: () => ws.current }));

import { MemoryRouter } from "react-router-dom";

import { usePlatformSkills } from "@/shared/hooks/usePlatformSkills";
import { AgentSkills } from "@/features/agents/components/detail/AgentSkills";
import { PlatformSkillDetailSchema, PlatformSkillListSchema } from "@/shared/lib/schemas";
import type { PlatformSkill } from "@/shared/lib/types";
import { mcpList } from "./fixtures/mcpServers";
import { findRow, renderPluginsPage } from "./fixtures/pluginsPage";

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
  api.getMcpServers.mockResolvedValue(mcpList());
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

describe("the built-in skills on Plugins", () => {
  it("are among your skills, in words, and say they are built in", async () => {
    api.getPlatformSkills.mockResolvedValue([skill("docx"), skill("pdf")]);
    renderPluginsPage("/plugins?kind=skill", ws);
    const word = await findRow("Word documents");
    expect(within(word).getByText("Built in · create and edit .docx")).toBeTruthy();
    // On for every agent: nothing to add, switch or remove from the list.
    expect(within(word).queryByRole("button", { name: /add|remove/i })).toBeNull();
    expect(within(word).queryByRole("switch")).toBeNull();
  });

  it("name our own skill in words, with no commit or link upstream", async () => {
    const ours = skill("workflows", { licence: "MIT", sourceLabel: "mAgenticX", sourceCommit: "", upstreamUrl: null });
    api.getPlatformSkills.mockResolvedValue([ours]);
    api.getPlatformSkillDetail.mockResolvedValue({ ...ours, content: "# Workflows", files: [] });
    renderPluginsPage("/plugins?kind=skill", ws);
    const row = await findRow("Workflows");
    expect(within(row).getByText("Built in · design, build and test workflows")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Workflows" }));
    expect((await screen.findAllByText("mAgenticX")).length).toBeGreaterThan(0);
    expect(document.querySelector("a[href*='github.com']")).toBeNull();
  });

  it("each have a page: always on, its source and its files, and no way to remove it", async () => {
    api.getPlatformSkills.mockResolvedValue([skill("pdf")]);
    api.getPlatformSkillDetail.mockResolvedValue({
      ...skill("pdf"),
      content: "---\nname: pdf\n---\n# PDF files",
      files: [{ path: "SKILL.md", content: "# PDF files", encoding: "utf-8", size: 11 }],
    });
    renderPluginsPage("/plugins?kind=skill", ws);
    fireEvent.click(within(await findRow("PDF")).getByRole("button", { name: "PDF" }));
    expect(screen.getByTestId("where").textContent).toBe("/plugins/skill/pdf?source=built-in");
    expect(await screen.findByRole("heading", { level: 2, name: "PDF" })).toBeTruthy();
    expect(screen.getAllByText("Always on").length).toBeGreaterThan(0);
    expect(screen.getByText(COMMIT.slice(0, 7))).toBeTruthy();
    // SKILL.md rendered, its frontmatter left out.
    expect(await screen.findByRole("heading", { name: "PDF files" })).toBeTruthy();
    expect(screen.queryByText(/name: pdf/)).toBeNull();
    expect(screen.queryByRole("button", { name: /remove/i })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});

describe("the built-in skills elsewhere", () => {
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
