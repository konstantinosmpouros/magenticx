/**
 * An image in Markdown text (an agent's answer, a thought, a preview).
 *
 * Written here rather than taken from Streamdown or react-markdown: their image
 * loads every `![alt](url)` straight from its site (Streamdown adds a download
 * button too). The app's security policy only loads images from this origin
 * (`img-src 'self' data: blob:`) — an image fetched from another site would
 * tell that site who is reading, and when — so a remote image showed broken.
 *
 * So:
 * - an image this page may load (our own path, a `data:` or `blob:` URL) renders
 *   as it is;
 * - any other http(s) image, in an answer's own text (`MessageImagesContext`),
 *   is kept on the answer: the first time it is shown the bridge fetches it
 *   once and saves it as an attachment with its URL (`save`), and from then on
 *   — this session or any later one — it is shown from that attachment, with
 *   no request to the site at all. Until it is saved, a skeleton frame holds
 *   its place. While the answer is still being written it cannot be saved yet,
 *   so it is displayed through the bridge (`remoteImageUrl`) and saved once the
 *   answer is;
 * - outside an answer's text (a thought, a preview) it is only displayed
 *   through the bridge;
 * - either way the picture has a small link to where it came from under it,
 *   and a click opens it large (`ImageLightbox`);
 * - when that cannot work (the bridge has no usable image, or there is no
 *   signed-in user, as on a public share page) it is a link chip: the site's
 *   icon, the alt text, opened in a new tab with no referrer;
 * - anything else (`javascript:`, `//host`, a relative path) is its alt text.
 *
 * The remote URL itself is never put in an `<img>`.
 */
import { useEffect, useState, type ComponentProps } from "react";
import { ExternalLink } from "lucide-react";
import { useTranslation } from "react-i18next";

import { remoteImageUrl } from "@/shared/lib/api";
import type { AttachmentOut, MessageImages } from "@/shared/lib/types";
import { useAttachmentObjectUrl } from "@/shared/hooks/useAttachmentObjectUrl";
import { useMessageImages } from "@/shared/hooks/useMessageImages";
import { useSessionUserId } from "@/shared/hooks/useSessionUserId";
import { ImageLightbox } from "@/shared/ui/ImageLightbox";
import { SiteIcon } from "@/shared/ui/site-icon";
import { cn } from "@/shared/lib/utils";

type MarkdownImageProps = ComponentProps<"img"> & { node?: unknown };

/** What this page is allowed to load: its own paths and inline image data. */
const loadsHere = (src: string): boolean =>
  /^data:image\//i.test(src) || src.startsWith("blob:") || (src.startsWith("/") && !src.startsWith("//"));

const remoteUrl = (src: string): URL | null => {
  try {
    const url = new URL(src);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
};

/** A link to the image's own page; the chip when the picture cannot be shown. */
function ImageLink({ url, label, compact }: { url: URL; label: string; compact?: boolean }) {
  const { t } = useTranslation("common");
  const host = url.hostname.replace(/^www\./, "");
  return (
    <a
      href={url.href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      title={t("image.openOn", { host })}
      // `!`: the answer's own link style (colour, underline) must not reach the chip.
      className={cn(
        "not-prose inline-flex max-w-full items-center gap-1.5 rounded-md align-middle text-xs !no-underline transition-colors focus-ring [&_*]:!no-underline",
        compact
          ? "px-1 py-0.5 !text-muted-foreground hover:!text-foreground"
          : "mx-0.5 border border-border bg-muted/50 px-1.5 py-0.5 !text-foreground/85 hover:bg-muted hover:!text-foreground",
      )}
    >
      <SiteIcon site={host} size={14} />
      {compact ? null : <span className="min-w-0 truncate">{label || t("image.image")}</span>}
      <span className="shrink-0 text-muted-foreground">{host}</span>
      <ExternalLink className="size-3 shrink-0 text-muted-foreground" aria-hidden />
    </a>
  );
}

export function MarkdownImage({ src, alt, className, node: _node, ...props }: MarkdownImageProps) {
  const userId = useSessionUserId();
  const images = useMessageImages();
  const source = typeof src === "string" ? src.trim() : "";
  const label = (alt ?? "").trim();

  if (source && loadsHere(source)) {
    return (
      <img
        src={source}
        alt={label}
        loading="lazy"
        decoding="async"
        className={cn("my-2 max-h-96 max-w-full rounded-lg", className)}
        {...props}
      />
    );
  }
  const url = source ? remoteUrl(source) : null;
  if (!url) return label ? <span>{label}</span> : null;
  if (!userId) return <ImageLink url={url} label={label} />;
  // Keyed by the URL: a different image is a fresh start, not a leftover state.
  return <RemoteImage key={url.href} url={url} label={label} userId={userId} images={images} />;
}

/**
 * A remote image shown from our own origin: from the answer's saved attachment
 * when there is one, else through the bridge, else the link chip. See the
 * module docstring for when each applies.
 */
function RemoteImage({
  url,
  label,
  userId,
  images,
}: {
  url: URL;
  label: string;
  userId: string;
  images: MessageImages | null;
}) {
  const { t } = useTranslation("common");
  const key = url.href;
  const [open, setOpen] = useState(false);
  // What this image's save answered: the attachment, until the message on
  // screen carries it too, or "none" (no image to keep: the chip).
  const [saveResult, setSaveResult] = useState<AttachmentOut | "none" | null>(null);
  // The display through the bridge failed (404: no usable image).
  const [proxyFailed, setProxyFailed] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // Shown through the bridge from the start (an answer still being written, or
  // no answer at all): it stays on screen while the saved copy takes over, so
  // the picture never blinks to a skeleton and back.
  const [displayedFirst] = useState(() => !images || images.streaming || !images.messageId);

  const saved = images?.saved.get(key) ?? (typeof saveResult === "object" ? saveResult : null);
  const saving = Boolean(images?.messageId && !images.streaming);
  // Saved only from the answer's stored text: once it exists, and only once.
  // Not an image the bridge already could not show: it would fail the same way.
  const canSave = saving && !saved && saveResult === null && !proxyFailed;
  const save = images?.save;
  useEffect(() => {
    if (!canSave || !save) return;
    let live = true;
    // `save` shares one request per URL and answer, so a re-run (a re-render
    // with a new `save`, StrictMode) never asks twice.
    void save(key).then((attachment) => {
      if (live) setSaveResult(attachment ?? "none");
    });
    return () => {
      live = false;
    };
  }, [canSave, save, key]);

  const savedUrl = useAttachmentObjectUrl(
    saved && images ? () => images.load(saved) : null,
    saved?.blobId ?? null,
    () => setLoadFailed(true),
  );

  // Through the bridge: no answer to keep it on, or not yet; or, shown that
  // way first, until the saved copy is ready.
  const viaProxy = !savedUrl && !proxyFailed && (!saving || displayedFirst);
  // The chip: nothing saved and the bridge has no image (its display failed,
  // or the save found none), or the saved copy cannot be read.
  const noImage = saved ? loadFailed : proxyFailed || saveResult === "none";
  if (noImage) return <ImageLink url={url} label={label} />;

  const shown = savedUrl ?? (viaProxy ? remoteImageUrl(userId, url.href) : null);
  // Spans, not a figure: an image sits inside a paragraph, where only phrasing content is valid.
  return (
    <span className="not-prose my-2 block max-w-full" data-testid="markdown-remote-image">
      {shown ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={label ? t("image.openLabelled", { label }) : t("image.open")}
          className="block max-w-full overflow-hidden rounded-lg border border-border bg-muted/40 focus-ring"
        >
          <img
            src={shown}
            alt={label}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            draggable={false}
            onError={() => (savedUrl ? setLoadFailed(true) : setProxyFailed(true))}
            className="block max-h-96 max-w-full cursor-zoom-in object-contain motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200"
          />
        </button>
      ) : (
        // The image's place while it is saved: a fixed frame (nothing is
        // resized), its shimmer a transform that stops for reduced motion.
        <span
          role="img"
          aria-label={label ? t("image.loadingLabelled", { label }) : t("image.loading")}
          aria-busy="true"
          data-testid="markdown-remote-image-skeleton"
          className="loading-skeleton block h-48 w-80 max-w-full rounded-lg border border-border bg-muted"
        />
      )}
      <span className="mt-1 flex min-w-0 items-center gap-2">
        {label ? <span className="min-w-0 truncate text-xs text-muted-foreground">{label}</span> : null}
        <ImageLink url={url} label={label} compact />
      </span>
      <ImageLightbox src={open ? shown : null} filename={label || url.hostname} onClose={() => setOpen(false)} />
    </span>
  );
}
