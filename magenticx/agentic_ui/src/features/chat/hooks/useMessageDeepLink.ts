import { useEffect, type RefObject } from "react";
import { useSearchParams } from "react-router-dom";

/** The chat URL's query parameter naming a message to open at: `/c/<id>?message=<messageId>`. */
export const MESSAGE_PARAM = "message";

/** How long the found message stays highlighted. */
const FLASH_MS = 1600;

/**
 * Opens a conversation at one message: the Artifacts page's "Open in chat"
 * links to `?message=<id>`, the message a file belongs to.
 *
 * Once the conversation has loaded and that message is on the page, the view
 * scrolls it to the top (smoothly unless reduced motion is asked for), it is
 * briefly ringed so the eye finds it, and the parameter is dropped from the URL
 * (replace, no history entry) so a refresh or the chat's own pinning does not
 * jump back. A message not on the page — another branch of the conversation —
 * just leaves the chat where it opened.
 *
 * Two animation frames after the load, so it runs after the chat's own first
 * scroll to the newest message instead of being overridden by it.
 */
export function useMessageDeepLink({
  viewportRef,
  loading,
  messageCount,
}: {
  viewportRef: RefObject<HTMLElement | null>;
  loading: boolean;
  /** Re-checked when messages arrive: the target may render after the load flag drops. */
  messageCount: number;
}): void {
  const [params, setParams] = useSearchParams();
  const target = params.get(MESSAGE_PARAM);

  useEffect(() => {
    if (!target || loading || messageCount === 0) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const viewport = viewportRef.current;
        const el = viewport?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(target)}"]`);
        if (viewport && el) {
          const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
          const delta = el.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
          viewport.scrollTo({ top: viewport.scrollTop + delta - 16, behavior: reduce ? "auto" : "smooth" });
          el.animate(
            [
              { boxShadow: "0 0 0 2px hsl(var(--primary) / 0.55)", borderRadius: "1rem" },
              { boxShadow: "0 0 0 2px hsl(var(--primary) / 0)", borderRadius: "1rem" },
            ],
            { duration: FLASH_MS, easing: "ease-out" },
          );
        }
        setParams(
          (current) => {
            const next = new URLSearchParams(current);
            next.delete(MESSAGE_PARAM);
            return next;
          },
          { replace: true },
        );
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [target, loading, messageCount, viewportRef, setParams]);
}
