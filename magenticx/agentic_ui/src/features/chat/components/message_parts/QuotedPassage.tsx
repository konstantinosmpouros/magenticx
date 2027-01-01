import { CornerDownRight, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useIsMobile } from "@/shared/hooks/use-mobile";
import { quoteEnds } from "@/shared/lib/quote";
import { cn } from "@/shared/lib/utils";

/**
 * The part of an answer a message is about: an arrow and the passage, quieter
 * than the question under it, in the composer and, the same, at the top of the
 * sent message. However long the passage, it takes two or three lines: its
 * start and its end. A passage of an answer does not open, since the whole text
 * is above; a part of a live page does (`open`).
 *
 * Custom: shadcn has no quote. Its shape follows assistant-ui's `QuoteBlock`
 * and `ComposerQuotePreview`.
 */
export function QuotedPassage({
  text,
  heading,
  onRemove,
  removeLabel,
  open,
  className,
}: {
  text: string;
  /** A quiet line over it: where its question goes. */
  heading?: string;
  /** Draws the ×: while the message is still being written. */
  onRemove?: () => void;
  /** What the × does, where it is not "Remove the quote". */
  removeLabel?: string;
  /** Opens what it is about. */
  open?: { label: string; run: (pressed: HTMLElement) => void };
  className?: string;
}) {
  const { t } = useTranslation("chat");
  const isMobile = useIsMobile();
  // One running text: a list's marks and line breaks would only add lines.
  const line = text.replace(/^- /gm, "").replace(/\s+/g, " ").trim();
  const shown = isMobile ? quoteEnds(line, 50, 45) : quoteEnds(line, 90, 80);
  const remove = removeLabel ?? t("quote.remove");

  return (
    <figure data-quote="" aria-label={t("quote.label", { text: shown })} className={cn("flex min-w-0 items-start gap-2", className)}>
      <CornerDownRight aria-hidden="true" className="mt-0.5 size-4 shrink-0 opacity-70" />
      <div className="min-w-0 flex-1">
        {heading ? <figcaption className="mb-0.5 text-xs font-medium text-primary">{heading}</figcaption> : null}
        {open ? (
          <button
            type="button"
            onClick={(event) => open.run(event.currentTarget)}
            aria-label={open.label}
            className="touch-hit relative block max-w-full break-words rounded-sm text-left text-[13px] leading-snug opacity-70 transition-opacity duration-150 hover:underline hover:opacity-100 focus-ring"
          >
            {shown}
          </button>
        ) : (
          <p className="break-words text-[13px] leading-snug opacity-70">{shown}</p>
        )}
      </div>
      {onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          aria-label={remove}
          title={remove}
          className="relative shrink-0 rounded-full p-0.5 opacity-70 transition-opacity duration-150 after:absolute after:-inset-3 after:content-[''] hover:opacity-100 focus-ring"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      ) : null}
    </figure>
  );
}
