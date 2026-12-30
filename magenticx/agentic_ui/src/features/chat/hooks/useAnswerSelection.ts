import { useCallback, useEffect, useState, type RefObject } from "react";

import { quotedText } from "@/shared/lib/quote";

export type AnswerSelection = { text: string; range: Range };

const elementOf = (node: Node | null): Element | null => (node instanceof Element ? node : (node?.parentElement ?? null));

/** The answer's text an end of the selection is in; null in anything else (a card, a user's message, the composer). */
const answerTextOf = (node: Node | null, viewport: Element): Element | null => {
  const text = elementOf(node)?.closest(".chat-markdown") ?? null;
  return text && viewport.contains(text) && !text.closest(".chat-user-bubble")
    ? text.closest("[data-message-id]")
    : null;
};

/**
 * The text the user has selected inside one answer, for the bar over it. Null
 * while a drag is still going (the bar would chase the pointer), and for a
 * selection that leaves the answer.
 */
export function useAnswerSelection(
  viewportRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): { selection: AnswerSelection | null; dismiss: () => void } {
  const [selection, setSelection] = useState<AnswerSelection | null>(null);
  const dismiss = useCallback(() => setSelection(null), []);

  useEffect(() => {
    if (!enabled) return undefined;
    let pressed = false;
    let frame = 0;
    const read = () => {
      const viewport = viewportRef.current;
      const selected = document.getSelection();
      if (!viewport || !selected || selected.isCollapsed || selected.rangeCount === 0) return setSelection(null);
      const range = selected.getRangeAt(0);
      const answer = answerTextOf(range.startContainer, viewport);
      if (!answer || answer !== answerTextOf(range.endContainer, viewport)) return setSelection(null);
      const text = quotedText(range);
      return setSelection(text ? { text, range: range.cloneRange() } : null);
    };
    // After the browser has settled the selection of a click or a key.
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(read);
    };
    const onDown = () => {
      pressed = true;
    };
    const onUp = () => {
      pressed = false;
      later();
    };
    const onChange = () => {
      if (!pressed) later();
      else if (document.getSelection()?.isCollapsed) setSelection(null);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointerup", onUp, true);
    // A touch that became the browser's own (its selection handles) ends so.
    document.addEventListener("pointercancel", onUp, true);
    document.addEventListener("selectionchange", onChange);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("pointercancel", onUp, true);
      document.removeEventListener("selectionchange", onChange);
    };
  }, [enabled, viewportRef]);

  return { selection: enabled ? selection : null, dismiss };
}
