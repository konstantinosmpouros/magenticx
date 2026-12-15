import { AnimatePresence, motion } from "framer-motion";
import { Download, X } from "lucide-react";
import { useCallback, useEffect, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { usePanelMotion } from "@/shared/lib/motion/panels";

/**
 * The full-bleed image viewer, shared by every surface that expands an image:
 * message attachments, the shared-conversation page, and tool results.
 *
 * It exists as one component because the three used to be separate copies of
 * the same markup, and a fix to one (the download button, Escape handling)
 * silently missed the others.
 *
 * Escape is handled here rather than left to the workspace's dismissal cascade,
 * because a lightbox opened from a tool result is not part of that cascade —
 * without this, Escape would close some unrelated surface instead.
 *
 * Callers keep it mounted and pass `src={null}` to close: it appears and leaves
 * with the shared panel motion (shared/lib/motion/panels), the image staying
 * on screen while it fades out.
 */
export type ImageLightboxProps = {
  /** The image to show; null or empty closes the lightbox. */
  src: string | null | undefined;
  /** Suggested download name. Extension is derived from the data when absent. */
  filename?: string;
  alt?: string;
  onClose: () => void;
};

const EXTENSION_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
};

/**
 * Best-effort filename. A caller-supplied name is kept but still gets an
 * extension appended when it lacks one, or the browser saves an extensionless
 * file the OS cannot open.
 */
function deriveFilename(src: string, given?: string): string {
  const mime = src.startsWith("data:") ? src.slice(5, src.indexOf(";")) : "";
  const extension = EXTENSION_BY_MIME[mime] ?? "png";
  if (!given) return `image.${extension}`;
  return /\.[a-z0-9]{2,4}$/i.test(given) ? given : `${given}.${extension}`;
}

/** `src` as a fallback download link, only when following it cannot run
 *  script: an http(s) or blob URL (a relative one resolves to this origin) or an
 *  image data URL. Anything else (`javascript:`, `data:text/html`) gives null.
 *  The CSP blocks inline script too; this keeps the link safe without relying on it. */
function safeFallbackHref(src: string): string | null {
  if (/^data:image\//i.test(src)) return src;
  try {
    const { protocol } = new URL(src, window.location.href);
    return protocol === "https:" || protocol === "http:" || protocol === "blob:" ? src : null;
  } catch {
    return null;
  }
}

/**
 * Whether a click on the image landed on its drawn picture rather than on the
 * letterbox around it. The `<img>` box fills the viewport (see below) and
 * `object-contain` centres the picture inside it, so the dark bands on either
 * side are part of the element: without this a click there — which looks like
 * a click on the backdrop — did nothing.
 */
function hitsPicture(event: MouseEvent<HTMLImageElement>): boolean {
  const img = event.currentTarget;
  const box = img.getBoundingClientRect();
  if (!img.naturalWidth || !img.naturalHeight) return true;
  const scale = Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight);
  const width = img.naturalWidth * scale;
  const height = img.naturalHeight * scale;
  const left = box.left + (box.width - width) / 2;
  const top = box.top + (box.height - height) / 2;
  return (
    event.clientX >= left && event.clientX <= left + width && event.clientY >= top && event.clientY <= top + height
  );
}

export function ImageLightbox({
  src,
  filename,
  alt,
  onClose,
}: ImageLightboxProps) {
  const { t } = useTranslation("common");
  const [isSaving, setIsSaving] = useState(false);
  const { panel } = usePanelMotion();
  const open = Boolean(src);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Capture phase + stopPropagation so the global dismissal cascade does
      // not also fire and close a second surface behind this one.
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose, open]);

  const handleDownload = useCallback(async () => {
    if (!src) return;
    setIsSaving(true);
    // Route every src kind (data:, blob:, same-origin API URL) through a blob
    // so the filename is honoured — a bare `download` attribute is ignored on
    // a cross-origin href and would open the image instead of saving it.
    let objectUrl: string | null = null;
    try {
      const response = await fetch(src);
      if (!response.ok) throw new Error(`status ${response.status}`);
      objectUrl = URL.createObjectURL(await response.blob());
    } catch {
      objectUrl = null;
    }

    const href = objectUrl ?? safeFallbackHref(src);
    if (href) {
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = deriveFilename(src, filename);
      // deepcode ignore DOMXSS: href is a fresh blob: URL or a vetted http(s)/blob/image-data URL (safeFallbackHref); the filename only sets the download attribute.
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    }
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    setIsSaving(false);
  }, [src, filename]);

  // Rendered into document.body rather than in place. `position: fixed` is
  // resolved against the nearest ancestor that establishes a containing block
  // (any transform, filter, backdrop-filter or contain in the message tree),
  // which scoped the overlay to the chat column instead of the viewport when a
  // tool result opened it. A portal has no ancestors to be trapped by.
  return createPortal(
    <AnimatePresence>
      {src ? (
        <div
          key="image-lightbox"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          onClick={onClose}
        >
          <motion.div
            aria-hidden="true"
            className="absolute inset-0 bg-black/80 backdrop-blur-sm"
            {...panel.backdrop}
          />
          <motion.div
            className="absolute right-4 top-4 z-10 flex items-center gap-2"
            onClick={(event) => event.stopPropagation()}
            {...panel.backdrop}
          >
            <button
              onClick={handleDownload}
              disabled={isSaving}
              className="rounded-full bg-black/50 p-2 text-white transition-colors hover:text-gray-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-50"
              aria-label={t("lightbox.download")}
            >
              <Download size={24} />
            </button>
            <button
              onClick={onClose}
              className="rounded-full bg-black/50 p-2 text-white transition-colors hover:text-gray-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              aria-label={t("lightbox.close")}
            >
              <X size={24} />
            </button>
          </motion.div>
          {/*
        Sized to the viewport rather than `w-auto`, so a small source (a tool
        result carries a 512px thumbnail, not the original) scales up to fill
        the screen the way a full-size attachment does. `object-contain` keeps
        the aspect ratio and letterboxes the remainder.
      */}
          <motion.img
            src={src}
            alt={alt ?? t("lightbox.fullPreview")}
            className="relative h-[95vh] w-[95vw] rounded-lg object-contain shadow-2xl"
            // A click on the picture keeps it open; one on the letterbox around
            // it closes, like anywhere else outside the picture.
            onClick={(event) => {
              event.stopPropagation();
              if (!hitsPicture(event)) onClose();
            }}
            {...panel.content}
          />
        </div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}
