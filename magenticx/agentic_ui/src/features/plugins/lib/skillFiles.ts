import type { SkillFile } from "@/shared/lib/types";
import { classifyAttachmentPreview } from "@/features/attachments/components/attachment_preview_parts/registry";

/**
 * How a skill's file shows in the skill page's file viewer. The text kinds
 * come from the attachment preview's classifier, so a file reads the same
 * here as it does attached in a chat; images and everything else without a
 * text body are this viewer's own.
 */
export type SkillFileView =
  | { kind: "markdown" }
  | { kind: "code"; language: string }
  | { kind: "csv" }
  | { kind: "text" }
  | { kind: "image"; src: string }
  | { kind: "binary" };

/** The entry file, selected when the viewer opens. */
export const SKILL_ENTRY_FILE = "SKILL.md";

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  ico: "image/x-icon",
};

/** Text files the attachment classifier leaves out, by extension → shiki grammar. */
const EXTRA_LANGUAGES: Record<string, string> = {
  toml: "toml",
  ini: "ini",
  cfg: "ini",
  mjs: "javascript",
  cjs: "javascript",
  bash: "bash",
  zsh: "bash",
  ps1: "powershell",
  r: "r",
  lua: "lua",
  swift: "swift",
};

/** A path's last segment. */
export const fileName = (path: string): string => path.split("/").pop() ?? path;

const extensionOf = (path: string): string => {
  const match = /\.([^.]+)$/.exec(fileName(path).toLowerCase());
  return match ? match[1] : "";
};

/** Which renderer a file gets. A binary with no bytes shipped is `binary`. */
export const skillFileView = (file: SkillFile): SkillFileView => {
  const ext = extensionOf(file.path);
  const imageType = IMAGE_TYPES[ext];
  if (imageType && file.content) {
    const src =
      file.encoding === "base64"
        ? `data:${imageType};base64,${file.content}`
        : `data:${imageType};charset=utf-8,${encodeURIComponent(file.content)}`;
    return { kind: "image", src };
  }
  if (imageType) return { kind: "binary" };
  if (file.encoding !== "utf-8") return { kind: "binary" };
  const preview = classifyAttachmentPreview({ name: fileName(file.path), mime: "" });
  if (preview.kind === "markdown") return { kind: "markdown" };
  if (preview.kind === "csv") return { kind: "csv" };
  if (preview.kind === "json") return { kind: "code", language: "json" };
  if (preview.kind === "code" && preview.language) return { kind: "code", language: preview.language };
  if (EXTRA_LANGUAGES[ext]) return { kind: "code", language: EXTRA_LANGUAGES[ext] };
  // Anything else read as UTF-8 text (txt, log, a dotfile) shows as plain text.
  if (preview.kind === "text" || preview.kind === "unsupported") return { kind: "text" };
  return { kind: "binary" };
};

/** The file's bytes as a Blob, for Download. Null when no bytes were shipped. */
export const skillFileBlob = (file: SkillFile): Blob | null => {
  if (file.encoding === "base64") {
    if (!file.content) return null;
    const binary = atob(file.content);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: IMAGE_TYPES[extensionOf(file.path)] ?? "application/octet-stream" });
  }
  return new Blob([file.content], { type: "text/plain;charset=utf-8" });
};
