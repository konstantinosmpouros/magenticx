/**
 * A title, a question or a summary in the room a work card has for it: the whole
 * text in the first look that holds it, else its part before a colon where that
 * is asked for, else as many whole words as fit. CSS alone ends a clamped line
 * inside a word ("purchas…"), so it is measured here, before the paint, and again
 * when the room changes. A screen reader has the whole text.
 */
import { useLayoutEffect, useRef, useState } from "react";

import { beforeColon, wholeWords } from "@/features/chat/lib/fitText";
import { cn } from "@/shared/lib/utils";

type Look = {
  /** The text's size and line height. */
  className: string;
  /** The most lines; without it, as many as its parent has room for. */
  lines?: number;
};

/** Only a really long word may break, at a syllable where the browser knows them. */
const WRAPS = "hyphens-auto [hyphenate-limit-chars:16_6_6] [overflow-wrap:anywhere]";

type Fitted = { of: string; text: string; look: number };

export function FittedText({
  as: Tag = "span",
  text,
  looks,
  nameFirst = false,
  className,
  testId,
}: {
  as?: "span" | "h3" | "p";
  text: string;
  /** From the one it should have to the one that holds most. */
  looks: readonly Look[];
  /** Rather the part before a colon than the beginning of the whole. */
  nameFirst?: boolean;
  className?: string;
  testId?: string;
}) {
  const box = useRef<HTMLElement>(null);
  const [fitted, setFitted] = useState<Fitted>({ of: text, text, look: 0 });
  const shown = fitted.of === text ? fitted : { of: text, text, look: 0 };
  const key = JSON.stringify(looks);
  const wraps = cn(WRAPS, className);

  useLayoutEffect(() => {
    const node = box.current;
    const parent = node?.parentElement;
    if (!node || !parent) return undefined;
    const choices = JSON.parse(key) as Look[];
    const measure = () => {
      // A copy beside it is measured: the text on screen is React's.
      const probe = node.cloneNode() as HTMLElement;
      probe.removeAttribute("data-testid");
      probe.setAttribute("aria-hidden", "true");
      parent.append(probe);
      const fits = (words: string, { className: size, lines }: Look): boolean => {
        probe.className = cn(wraps, size);
        probe.style.cssText = `position:absolute;visibility:hidden;display:block;width:${node.clientWidth}px`;
        probe.textContent = words;
        const line = parseFloat(getComputedStyle(probe).lineHeight);
        // Half a line of tolerance: heights come rounded.
        return !(probe.offsetHeight > (lines ? lines * line : parent.clientHeight) + line / 2);
      };
      const last = choices.length - 1;
      const whole = choices.findIndex((look) => fits(text, look));
      const name = whole < 0 && nameFirst ? beforeColon(text) : null;
      const cut = name ?? text;
      const next: Fitted =
        whole >= 0
          ? { of: text, text, look: whole }
          : { of: text, look: last, text: name && fits(name, choices[last]!) ? name : wholeWords(cut, (words) => fits(words, choices[last]!)) };
      probe.remove();
      setFitted((was) => (was.of === next.of && was.text === next.text && was.look === next.look ? was : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(parent);
    // The app's fonts may come after the first measure, and they are wider or narrower.
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [text, key, nameFirst, wraps]);

  const look = looks[shown.look] ?? looks[0]!;
  return (
    <Tag
      ref={box as never}
      title={text}
      data-testid={testId}
      // The clamp is for one word longer than the room.
      className={cn(wraps, look.className, "line-clamp-[var(--lines)]")}
      style={{ ["--lines" as string]: look.lines ?? "none" }}
    >
      {shown.text === text ? (
        text
      ) : (
        <>
          <span aria-hidden>{shown.text}</span>
          <span className="sr-only">{text}</span>
        </>
      )}
    </Tag>
  );
}
