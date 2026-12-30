import { useMemo, useRef, type PointerEvent, type MouseEvent, type RefObject } from "react";
import { MessageSquarePlus } from "lucide-react";
import { PiQuotes } from "react-icons/pi";
import { useTranslation } from "react-i18next";

import { useAnswerSelection } from "@/features/chat/hooks/useAnswerSelection";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { Popover, PopoverAnchor, PopoverContent } from "@/shared/ui/popover";

/** A press on the bar must not end the selection it is about. */
const holdSelection = (event: PointerEvent | MouseEvent) => event.preventDefault();

const BUTTON =
  "flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors duration-150 hover:bg-[hsl(var(--hover-surface))] active:bg-[hsl(var(--hover-surface-strong))] focus-ring [@media(pointer:coarse)]:h-11";

/**
 * The small bar over text selected in an answer: Quote asks about it here, "Ask
 * in a side chat" in a new nested conversation (as `/btw`). Either puts the
 * passage over the composer's text; nothing is sent until the user asks.
 *
 * Built on our Radix popover with the selection as its anchor. The canvas has a
 * bar of its own (`CanvasSelectionMenu`), tied to its editor and loaded with it.
 */
export function AnswerSelectionBar({
  viewportRef,
  topInset,
}: {
  viewportRef: RefObject<HTMLElement | null>;
  /** How much of the view's top is behind the chat header. */
  topInset: number;
}) {
  const { t } = useTranslation("chat");
  const setQuote = useWorkspaceStore((s) => s.setQuote);
  // Only a stored conversation that is not nested itself can have one nested under it.
  const canAskAside = useWorkspaceStore(({ currentConversation: open }) =>
    Boolean(open?.id && !open.id.startsWith("shared:") && !open.nestedParentId),
  );
  const { selection, dismiss } = useAnswerSelection(viewportRef, true);
  const range = selection?.range ?? null;

  // The passage's box, kept inside the part of the chat on screen: a long
  // passage has its first line far above, and the bar still belongs in view.
  const anchor = useMemo(
    () => ({
      contextElement: viewportRef.current ?? undefined,
      getBoundingClientRect: () => {
        const box = range?.getBoundingClientRect() ?? new DOMRect();
        const view = viewportRef.current?.getBoundingClientRect();
        if (!view) return box;
        const top = Math.min(Math.max(box.top, view.top + topInset + 48), Math.max(box.bottom, view.top));
        return new DOMRect(box.left, top, box.width, Math.max(0, Math.min(box.bottom, view.bottom) - top));
      },
    }),
    [range, topInset, viewportRef],
  );
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;

  const ask = (aside: boolean) => {
    if (!selection) return;
    setQuote({ text: selection.text, aside });
    document.getSelection()?.removeAllRanges();
    dismiss();
  };
  // A finger's selection brings the browser's own menu above it.
  const touch = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;

  return (
    <Popover open={selection !== null} onOpenChange={(open) => (open ? undefined : dismiss())}>
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverContent
        role="toolbar"
        aria-label={t("quote.actions")}
        side={touch ? "bottom" : "top"}
        align="center"
        sideOffset={touch ? 16 : 8}
        collisionPadding={8}
        hideWhenDetached
        // The focus stays where it is: taking it would drop the selection.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onPointerDown={holdSelection}
        onMouseDown={holdSelection}
        className="flex items-center gap-0.5 rounded-xl border-border/70 bg-popover p-1 text-popover-foreground shadow-foreground/10 motion-reduce:animate-none"
      >
        <button type="button" onClick={() => ask(false)} className={BUTTON}>
          <PiQuotes aria-hidden="true" className="size-4 text-primary" />
          {t("quote.quote")}
        </button>
        {canAskAside ? (
          <>
            <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border/80" />
            <button type="button" onClick={() => ask(true)} className={BUTTON}>
              <MessageSquarePlus aria-hidden="true" className="size-4 text-primary" />
              {t("quote.askAside")}
            </button>
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
