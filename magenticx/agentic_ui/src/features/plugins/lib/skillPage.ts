import type { CatalogueSkill, PlatformSkill, SkillFile, UserSkill } from "@/shared/lib/types";
import { builtInName } from "./builtInSkills";

/**
 * What a skill's page (`/plugins/skill/:skillId`, plan 51) shows, from either
 * side of the library: one of the user's skills (added from the catalogue, or
 * custom), a catalogue skill not added yet, or one that ships with the app.
 */
export type SkillPageModel = {
  /** The skill's id: its name in the user's list, its id in the catalogue. */
  name: string;
  /** The name on screen. */
  title: string;
  description: string;
  category: string;
  /** Made in the Skill Builder: the user's only, no upstream. */
  custom: boolean;
  /** Ships with the app: on for every agent, nothing to add or remove. */
  builtIn: boolean;
  /** In the user's list. */
  added: boolean;
  sourceId: string | null;
  sourceLabel: string | null;
  upstreamUrl: string | null;
  commit: string | null;
  licence: string | null;
};

/** One of the user's skills, as its page reads it. */
export const poolSkillModel = (skill: UserSkill): SkillPageModel => ({
  name: skill.name,
  title: skill.name,
  description: skill.description,
  category: skill.category,
  custom: skill.type === "custom",
  builtIn: false,
  added: true,
  sourceId: skill.provenance?.sourceId ?? null,
  sourceLabel: skill.provenance?.sourceLabel ?? null,
  upstreamUrl: skill.provenance?.upstreamUrl ?? null,
  commit: skill.provenance?.commit ?? null,
  licence: skill.provenance?.licence ?? null,
});

/** A catalogue skill not added yet, as its page reads it. */
export const catalogueSkillModel = (skill: CatalogueSkill): SkillPageModel => ({
  name: skill.skillId,
  title: skill.name,
  description: skill.description,
  category: skill.category,
  custom: false,
  builtIn: false,
  added: false,
  sourceId: skill.sourceId,
  sourceLabel: skill.sourceLabel,
  upstreamUrl: skill.upstreamUrl,
  commit: skill.commit,
  licence: skill.licence,
});

/** A skill that ships with the app, as its page reads it. */
export const builtInSkillModel = (skill: PlatformSkill): SkillPageModel => ({
  name: skill.name,
  title: builtInName(skill.name),
  description: skill.description,
  category: "",
  custom: false,
  builtIn: true,
  added: false,
  sourceId: null,
  sourceLabel: skill.sourceLabel || null,
  upstreamUrl: skill.upstreamUrl,
  commit: skill.sourceCommit,
  licence: skill.licence,
});

/** SKILL.md without its frontmatter fence, for the rendered preview. */
export const skillBody = (markdown: string): string => markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/, "");

/**
 * A file's size in bytes: the size the backend recorded, else (some sources
 * send none, or 0) measured from the content itself — UTF-8 bytes for text,
 * the decoded length for base64.
 */
export const skillFileBytes = (file: SkillFile): number => {
  if (file.size) return file.size;
  if (file.encoding === "base64") {
    const body = file.content.replace(/\s/g, "");
    const padding = body.endsWith("==") ? 2 : body.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((body.length * 3) / 4) - padding);
  }
  return new TextEncoder().encode(file.content).length;
};

/** The folder's size in words: "4.2 KB · 3 files" (binary files count by their size too). */
export const folderSize = (files: readonly SkillFile[]): string => {
  const bytes = files.reduce((total, file) => total + skillFileBytes(file), 0);
  const size = bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
  return `${size} · ${files.length} ${files.length === 1 ? "file" : "files"}`;
};

/**
 * A pinned version, short: a commit reads as git does (7 characters); a
 * publisher digest keeps its scheme so it is not mistaken for a commit.
 */
export const shortVersion = (commit: string): string =>
  commit.startsWith("sha256:") ? `sha256:${commit.slice(7, 15)}` : commit.slice(0, 7);
