// @vitest-environment happy-dom
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Inspecting a catalogue skill before adding it (Plugins → Skills → Browse
 * catalogue).
 *
 * Pinned here:
 * - the contract keeps only safe values (an https upstream link) and parses
 *   the files like a user skill's (path-less entries dropped);
 * - the hook reads a skill's files on its first open only, once even for two
 *   quick opens, and keeps a failure for a retry;
 * - a result opens in place to its provenance and its file tree, and opening
 *   never adds it;
 * - Add still works from the row, without opening it;
 * - a failed read says so inline and retries.
 */

const { api } = vi.hoisted(() => ({
  api: {
    searchCatalogue: vi.fn(),
    getCatalogueSkillDetail: vi.fn(),
  },
}));
vi.mock("@/shared/lib/api", () => api);

import SkillCatalogue from "@/features/plugins/components/skills_parts/SkillCatalogue";
import { useCatalogueSkillDetails } from "@/features/plugins/hooks/useCatalogueSkillDetails";
import { CatalogueSkillDetailSchema } from "@/shared/lib/schemas";
import type { CatalogueSkill, CatalogueSkillDetail } from "@/shared/lib/types";

const COMMIT = "c".repeat(40);

const result: CatalogueSkill = {
  sourceId: "ecc",
  sourceLabel: "affaan-m/ECC",
  skillId: "postgres-patterns",
  name: "postgres-patterns",
  description: "Postgres patterns for production schemas.",
  category: "database",
  licence: "MIT",
  commit: COMMIT,
  upstreamUrl: `https://github.com/affaan-m/ECC/tree/${COMMIT}/skills/postgres-patterns`,
};

const detail: CatalogueSkillDetail = {
  ...result,
  content: "---\nname: postgres-patterns\n---\n# Postgres patterns",
  files: [
    {
      path: "SKILL.md",
      content: "---\nname: postgres-patterns\n---\n# Postgres patterns",
      encoding: "utf-8",
      size: 48,
    },
    { path: "references/indexes.md", content: "Use partial indexes.", encoding: "utf-8", size: 20 },
  ],
};

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.searchCatalogue.mockResolvedValue({
    results: [result],
    total: 1,
    limit: 10,
    offset: 0,
    remoteEnabled: true,
  });
});

const renderCatalogue = (onAdd = vi.fn().mockResolvedValue(true)) => {
  render(<SkillCatalogue mySkills={[]} onAdd={onAdd} onCreateNamed={vi.fn()} />);
  return onAdd;
};

// The toggle's name starts with the skill's name; Add's starts with "Add".
const rowToggle = () => screen.findByRole("button", { name: /^postgres-patterns/ });

describe("the contract", () => {
  it("parses the detail like a search row plus its files", () => {
    const parsed = CatalogueSkillDetailSchema.parse({
      source_id: "ecc",
      source_label: "affaan-m/ECC",
      skill_id: "postgres-patterns",
      name: "postgres-patterns",
      upstream_url: "javascript:alert(1)",
      content: "# body",
      files: [
        { path: "SKILL.md", content: "# body", encoding: "utf-8", size: 6 },
        { path: "assets/logo.png", content: "", encoding: "base64", size: 2048 },
        { content: "no path" },
        null,
      ],
    });
    expect(parsed.skillId).toBe("postgres-patterns");
    expect(parsed.upstreamUrl).toBeNull();
    expect(parsed.content).toBe("# body");
    expect(parsed.files.map((f) => f.path)).toEqual(["SKILL.md", "assets/logo.png"]);
    expect(CatalogueSkillDetailSchema.parse({ files: "nope" }).files).toEqual([]);
  });
});

describe("useCatalogueSkillDetails", () => {
  it("reads a skill once, however often it is opened", async () => {
    api.getCatalogueSkillDetail.mockResolvedValue(detail);
    const { result: hook } = renderHook(() => useCatalogueSkillDetails());
    act(() => {
      hook.current.load(result);
      hook.current.load(result);
    });
    await waitFor(() => expect(hook.current.details["ecc/postgres-patterns"]).toBeTruthy());
    act(() => hook.current.load(result));
    expect(api.getCatalogueSkillDetail).toHaveBeenCalledTimes(1);
    expect(api.getCatalogueSkillDetail).toHaveBeenCalledWith("ecc", "postgres-patterns");
  });

  it("keeps a failure for a retry, and clears it on the next load", async () => {
    api.getCatalogueSkillDetail
      .mockRejectedValueOnce(new Error("source down"))
      .mockResolvedValueOnce(detail);
    const { result: hook } = renderHook(() => useCatalogueSkillDetails());
    act(() => hook.current.load(result));
    await waitFor(() => expect(hook.current.errors["ecc/postgres-patterns"]).toBe("source down"));
    act(() => hook.current.load(result));
    expect(hook.current.errors["ecc/postgres-patterns"]).toBeUndefined();
    await waitFor(() => expect(hook.current.details["ecc/postgres-patterns"]).toBeTruthy());
  });
});

describe("a catalogue result", () => {
  it("opens to its provenance and file tree without adding it", async () => {
    api.getCatalogueSkillDetail.mockResolvedValue(detail);
    const onAdd = renderCatalogue();
    const toggle = await rowToggle();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(api.getCatalogueSkillDetail).not.toHaveBeenCalled(); // nothing read until opened

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("affaan-m/ECC")).toBeTruthy();
    expect(screen.getByText(COMMIT.slice(0, 7))).toBeTruthy();
    expect(screen.getByText("MIT")).toBeTruthy();
    const link = screen.getByRole("link", { name: /view source/i });
    expect(link.getAttribute("href")).toBe(result.upstreamUrl);
    expect(link.closest("button")).toBeNull();

    // The tree: SKILL.md selected first, the folder and its file beside it.
    expect(await screen.findByText(/# Postgres patterns/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "references" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByText("2 files")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "indexes.md" }));
    expect(await screen.findByText("Use partial indexes.")).toBeTruthy();

    // Closing and opening again reads nothing more, and nothing was added.
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(api.getCatalogueSkillDetail).toHaveBeenCalledTimes(1);
    expect(onAdd).not.toHaveBeenCalled();
    // Add is still on the row.
    expect(screen.getByRole("button", { name: "Add postgres-patterns from affaan-m/ECC" })).toBeTruthy();
  });

  it("still adds from the row, without opening it", async () => {
    const onAdd = renderCatalogue();
    await rowToggle();
    fireEvent.click(screen.getByRole("button", { name: "Add postgres-patterns from affaan-m/ECC" }));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("ecc", "postgres-patterns"));
    expect(api.getCatalogueSkillDetail).not.toHaveBeenCalled();
    expect(await rowToggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("shows a skill already in your list without an Add, and still opens it", async () => {
    api.getCatalogueSkillDetail.mockResolvedValue(detail);
    render(
      <SkillCatalogue
        mySkills={[
          { name: "postgres-patterns", type: "remote", description: "", source_path: "", category: "", provenance: null },
        ]}
        onAdd={vi.fn()}
        onCreateNamed={vi.fn()}
      />,
    );
    fireEvent.click(await rowToggle());
    expect(screen.getByText("In your skills")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(await screen.findByText(/# Postgres patterns/)).toBeTruthy();
  });

  it("says when the files could not be read, and retries", async () => {
    api.getCatalogueSkillDetail
      .mockRejectedValueOnce(new Error("The skill's source could not be reached."))
      .mockResolvedValueOnce(detail);
    const onAdd = renderCatalogue();
    fireEvent.click(await rowToggle());
    expect(screen.getByText("Loading files…")).toBeTruthy();
    expect(await screen.findByText(/Couldn't load the files\./)).toBeTruthy();
    expect(screen.getByText(/source could not be reached/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(await screen.findByText(/# Postgres patterns/)).toBeTruthy();
    expect(api.getCatalogueSkillDetail).toHaveBeenCalledTimes(2);
    expect(onAdd).not.toHaveBeenCalled();
  });
});
