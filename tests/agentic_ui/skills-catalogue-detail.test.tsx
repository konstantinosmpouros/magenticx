// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

/**
 * A catalogue skill as its page reads it (Plugins → a skill's page, plan 51).
 *
 * Pinned here:
 * - the contract keeps only safe values (an https upstream link) and parses
 *   the files like a user skill's (path-less entries dropped);
 * - the page model reads a catalogue skill and one of the user's alike;
 * - SKILL.md is shown without its frontmatter, and the folder's size is said
 *   in words.
 */

import { CatalogueSkillDetailSchema } from "@/shared/lib/schemas";
import type { CatalogueSkill, UserSkill } from "@/shared/lib/types";
import { catalogueSkillModel, folderSize, poolSkillModel, skillBody } from "@/features/plugins/lib/skillPage";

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

describe("the page model", () => {
  it("reads a catalogue skill as not added, with its provenance", () => {
    const model = catalogueSkillModel(result);
    expect(model).toMatchObject({ name: "postgres-patterns", added: false, custom: false, sourceId: "ecc", commit: COMMIT });
  });

  it("reads one of the user's skills as added, custom or from its source", () => {
    const custom: UserSkill = {
      name: "weekly-report",
      type: "custom",
      description: "",
      source_path: "",
      category: "",
      provenance: null,
    };
    expect(poolSkillModel(custom)).toMatchObject({ added: true, custom: true, sourceId: null });
    const remote: UserSkill = {
      ...custom,
      name: "postgres-patterns",
      type: "remote",
      provenance: { sourceId: "ecc", sourceLabel: "affaan-m/ECC", commit: COMMIT, licence: "MIT", upstreamUrl: null },
    };
    expect(poolSkillModel(remote)).toMatchObject({ added: true, custom: false, sourceLabel: "affaan-m/ECC" });
  });

  it("drops SKILL.md's frontmatter and sizes the folder", () => {
    expect(skillBody("---\nname: x\n---\n\n# Body")).toBe("# Body");
    expect(skillBody("# No fence")).toBe("# No fence");
    expect(folderSize([{ path: "a", content: "", encoding: "utf-8", size: 512 }])).toBe("512 B · 1 file");
    expect(
      folderSize([
        { path: "a", content: "", encoding: "utf-8", size: 1024 },
        { path: "b", content: "", encoding: "base64", size: 1536 },
      ]),
    ).toBe("2.5 KB · 2 files");
  });
});
