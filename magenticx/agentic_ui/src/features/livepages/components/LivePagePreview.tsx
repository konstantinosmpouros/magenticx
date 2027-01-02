/**
 * A live page in small, for its card: the page itself, laid out as on a wide
 * screen (`pageWidth`) and scaled down, only its top. It is a picture as far as
 * the reader is concerned: out of reach of the pointer, the keyboard and a
 * screen reader (`inert`), and nothing it posts is listened to. It runs only near the
 * view and with a free slot (`usePreviewSlot`), a skeleton until it has loaded,
 * and the card's plain wash with an icon when it cannot be opened.
 *
 * Written here because no ready-made component shows a document in small.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { PanelsTopLeft } from "lucide-react";

import { cn } from "@/shared/lib/utils";

import { useLivePageAddress } from "../hooks/useLivePageAddress";
import { usePreviewSlot } from "../hooks/usePreviewSlot";

export function LivePagePreview({
  userId,
  conversationId,
  versionId,
  title,
  scrollRoot,
  pageWidth = 1280,
  skeleton = true,
}: {
  userId: string;
  conversationId: string;
  versionId: string;
  title: string;
  /** The scroller the card is in (a selector for `closest`). */
  scrollRoot: string;
  /** The width the page is laid out at (px): a smaller one reads larger on the card. */
  pageWidth?: number;
  /** What stands there until the page has loaded (a skeleton) or when it cannot open (an icon); off where the card already shows a drawing of it. */
  skeleton?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const running = usePreviewSlot(box, scrollRoot);
  const { address, failed } = useLivePageAddress({ userId, conversationId, versionId }, running);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const url = running ? (address?.url ?? null) : null;

  useEffect(() => {
    const node = box.current;
    if (!node) return undefined;
    const measure = () => setSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // Dropped when far away: the next one loads from the start.
  useEffect(() => {
    if (!url) setLoadedUrl(null);
  }, [url]);

  // React 18 does not know the attribute.
  const makeInert = useCallback((node: HTMLIFrameElement | null) => {
    if (node) node.inert = true;
  }, []);

  const scale = (size?.width || pageWidth) / pageWidth;
  const loaded = url !== null && loadedUrl === url;
  return (
    <div ref={box} className="pointer-events-none absolute inset-0" data-testid="live-page-preview">
      {loaded || !skeleton ? null : failed ? (
        <span className="absolute inset-0 grid place-items-center text-muted-foreground">
          <PanelsTopLeft className="h-7 w-7" strokeWidth={1.5} />
        </span>
      ) : (
        <span className="loading-skeleton absolute inset-0" data-testid="live-page-skeleton" />
      )}
      {url && size ? (
        <iframe
          key={url}
          ref={makeInert}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          src={url}
          title={title}
          aria-hidden
          tabIndex={-1}
          scrolling="no"
          onLoad={() => setLoadedUrl(url)}
          className={cn(
            "absolute left-0 top-0 origin-top-left border-0 bg-white transition-opacity duration-200 ease-out motion-reduce:transition-none",
            !loaded && "opacity-0",
          )}
          style={{ width: pageWidth, height: size.height / scale, transform: `scale(${scale})` }}
        />
      ) : null}
    </div>
  );
}
