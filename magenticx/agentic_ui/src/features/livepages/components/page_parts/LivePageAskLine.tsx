/**
 * The ask bar opened: what the request is about, over one line to write in,
 * with the pick button and Send. Built from the canvas's Ask agent pieces
 * (`askPill`) and the chat's quote, not from its card (`CanvasAskCard`): that
 * one is a popover about a passage, with preset changes a page has no use for.
 */
import type { ReactNode, RefObject } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUp } from "lucide-react";

import { CanvasHint } from "@/features/canvas/components/canvas_parts/CanvasHint";
import { ASK_INPUT, ASK_SEND } from "@/features/canvas/lib/askPill";
import { QuotedPassage } from "@/features/chat/components/message_parts/QuotedPassage";
import { LIVE_PAGE_ASK_LIMIT } from "@/shared/lib/livePages";
import { Orb } from "@/shared/ui/orb";

export function LivePageAskLine({
  input,
  about,
  picked,
  picking,
  draft,
  reason,
  pickButton,
  onDraft,
  onUnpick,
  onSend,
  onClose,
}: {
  input: RefObject<HTMLInputElement>;
  /** What the request is about, in words: the picked part, or the page's title. */
  about: string;
  picked: boolean;
  /** The next press in the page picks: the line says so in the quote's place. */
  picking: boolean;
  draft: string;
  /** Why nothing can be sent now, or null. */
  reason: string | null;
  pickButton: ReactNode;
  onDraft: (draft: string) => void;
  onUnpick: () => void;
  onSend: () => void;
  /** Escape, or the × when nothing is picked. */
  onClose: () => void;
}) {
  const { t } = useTranslation("livepages");
  const ready = draft.trim().length > 0 && !reason;
  return (
    <form
      aria-label={t("ask.bar")}
      data-testid="live-page-ask-line"
      className="pointer-events-auto w-full max-w-[470px] space-y-2 rounded-2xl border border-border/70 bg-popover p-2.5 text-popover-foreground shadow-lg shadow-foreground/5"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onSend();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      {picking ? (
        <p className="px-2 text-[13px] leading-snug text-primary">{t("ask.picking")}</p>
      ) : (
        <QuotedPassage
          text={about}
          className="px-2"
          onRemove={picked ? onUnpick : onClose}
          removeLabel={picked ? undefined : t("ask.close")}
        />
      )}
      <div className="flex items-center gap-1.5">
        <Orb size={26} className="shrink-0" />
        <input
          ref={input}
          autoFocus
          autoComplete="off"
          aria-label={t("ask.input")}
          placeholder={t("ask.placeholder")}
          maxLength={LIVE_PAGE_ASK_LIMIT}
          value={draft}
          onChange={(event) => onDraft(event.target.value)}
          className={ASK_INPUT}
        />
        {pickButton}
        <CanvasHint label={reason ?? t("ask.send")} keys={reason ? undefined : "Enter"} side="top">
          <button type="submit" aria-label={t("ask.send")} aria-disabled={!ready} className={ASK_SEND}>
            <ArrowUp className="size-4" aria-hidden />
          </button>
        </CanvasHint>
      </div>
      {reason ? <p className="px-2 text-xs text-muted-foreground">{reason}</p> : null}
    </form>
  );
}
