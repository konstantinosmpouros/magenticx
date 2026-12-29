import { useEffect, useRef, type RefObject } from "react";
import { useSearchParams } from "react-router-dom";

import { ROOT_KEY, branchSelectionsForMessage } from "@/features/chat/lib/branchMemory";
import type { MessageOut } from "@/shared/lib/types";

/** The chat URL's query parameter naming a message to open at: `/c/<id>?message=<messageId>`. */
export const MESSAGE_PARAM = "message";

/** How long the found message stays highlighted. */
const FLASH_MS = 1600;

/**
 * Opens a conversation at one message: the Artifacts page's "Open in chat"
 * links to `?message=<id>`, the message a file belongs to.
 *
 * When that message is on another branch of the conversation (a retry or an
 * edit made siblings — the tree is append-only), the branch holding it is
 * selected first, every sibling choice from the root down to it, so the chat
 * shows the answer the file came from, not whichever branch it opened on.
 * (A conversation opened fresh already enters on that branch: the entry
 * snap reads the same parameter, useActiveRunBranchSnap. This covers the
 * conversation that was already open.) Once the message is on
 * the page, the view scrolls it to the top (smoothly unless reduced motion is
 * asked for), it is briefly ringed so the eye finds it, and the parameter is
 * dropped from the URL (replace, no history entry) so a refresh or the chat's
 * own pinning does not jump back. A message in no branch (deleted, or another
 * conversation's) just leaves the chat where it opened.
 *
 * Two animation frames after the load, so it runs after the chat's own first
 * scroll to the newest message instead of being overridden by it.
 */
export function useMessageDeepLink({
  viewportRef,
  topInset = 0,
  loading,
  messages,
  branchChildrenMap,
  onSelectBranch,
}: {
  viewportRef: RefObject<HTMLElement | null>;
  /** How much of the view's top is behind the chat header. */
  topInset?: number;
  loading: boolean;
  /** The branch on screen; re-checked when it changes (the target may render after the load flag drops). */
  messages: readonly MessageOut[];
  /** Every message grouped by parent: where to find another branch's message. */
  branchChildrenMap: Readonly<Record<string, readonly MessageOut[]>>;
  /** Selects a sibling at one fork; absent where branches can't be switched (nothing is selected then). */
  onSelectBranch?: (parentId: string | null, index: number) => void;
}): void {
  const [params, setParams] = useSearchParams();
  const target = params.get(MESSAGE_PARAM);
  const messageCount = messages.length;
  const onPath = Boolean(target) && messages.some((message) => message.id === target);
  // The target a branch switch was already asked for: asked once only, so a
  // selection that does not bring it on screen can never loop.
  const revealedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!target || loading || messageCount === 0) return;
    if (!onPath && onSelectBranch && revealedRef.current !== target) {
      const everyMessage = Object.values(branchChildrenMap).flat();
      const choices = branchSelectionsForMessage(everyMessage, target);
      if (choices) {
        revealedRef.current = target;
        // Every fork from the root down: the path then runs through the target.
        // Batched into one render; the effect runs again once it is on screen.
        for (const [key, index] of Object.entries(choices)) {
          onSelectBranch(key === ROOT_KEY ? null : key, index);
        }
        return;
      }
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const viewport = viewportRef.current;
        const el = viewport?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(target)}"]`);
        if (viewport && el) {
          const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
          const delta = el.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
          viewport.scrollTo({ top: viewport.scrollTop + delta - 16 - topInset, behavior: reduce ? "auto" : "smooth" });
          el.animate(
            [
              { boxShadow: "0 0 0 2px hsl(var(--primary) / 0.55)", borderRadius: "1rem" },
              { boxShadow: "0 0 0 2px hsl(var(--primary) / 0)", borderRadius: "1rem" },
            ],
            { duration: FLASH_MS, easing: "ease-out" },
          );
        }
        revealedRef.current = null;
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
  }, [target, loading, messageCount, onPath, branchChildrenMap, onSelectBranch, viewportRef, topInset, setParams]);
}
