/**
 * The preview header's second line: what the file is and how big, e.g.
 * "Markdown · 19 B", "PowerPoint · 2.4 MB · 12 slides" or "Excel · 22.9 KB ·
 * 3 sheets". The MIME type is
 * left out on purpose: it repeats the label in a form people don't read.
 */
import { i18n } from "@/shared/lib/i18n";
import {
  formatBytes,
  type AttachmentPreviewDescriptor,
} from "@/features/attachments/components/attachment_preview_parts/registry";

/** Shorter names than the registry's labels, which also word error messages. */
const SHORT_LABELS: Partial<Record<AttachmentPreviewDescriptor["kind"], string>> = {
  docx: "Word",
  xlsx: "Excel",
  pptx: "PowerPoint",
};

/** The count of a rendered PDF's pages, worded for the file it came from. */
function pageCountLabel(kind: AttachmentPreviewDescriptor["kind"], pages: number): string {
  return kind === "pptx"
    ? i18n.t("attachments:subtitle.slides", { count: pages })
    : i18n.t("attachments:subtitle.pages", { count: pages });
}

export function previewSubtitle(
  descriptor: AttachmentPreviewDescriptor,
  size: number | undefined,
  pageCount: number | null,
  sheetCount: number | null = null,
): string {
  return [
    SHORT_LABELS[descriptor.kind] ?? descriptor.label,
    formatBytes(size),
    sheetCount
      ? i18n.t("attachments:subtitle.sheets", { count: sheetCount })
      : pageCount
        ? pageCountLabel(descriptor.kind, pageCount)
        : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
