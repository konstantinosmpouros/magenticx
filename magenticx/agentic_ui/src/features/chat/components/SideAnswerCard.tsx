import { useTranslation } from "react-i18next";

import { ComposerNote, NOTE_BUTTON } from "@/features/chat/components/ComposerNote";
import type { SideQuestion } from "@/features/chat/hooks/useSideQuestion";
import { cn } from "@/shared/lib/utils";
import { CopyButton } from "@/shared/ui/copy-button";
import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import { ShimmeringText } from "@/shared/ui/shadcn-io/shimmering-text";

/**
 * The answer to a `/btw` question, over the composer: the question, then the
 * agent's answer, scrolling when long. It is not part of the conversation, so
 * it sits outside the messages and goes with its ✕.
 */
export function SideAnswerCard({ side, onClose }: { side: SideQuestion; onClose: () => void }) {
  const { t } = useTranslation("chat");
  return (
    <ComposerNote
      label={t("sideQuestion.aria")}
      heading={
        <p className="line-clamp-2 break-words" title={side.question}>
          {side.question}
        </p>
      }
      mood={side.error !== null ? "sad" : side.answer !== null ? "speaking" : "thinking"}
      actions={
        side.answer !== null ? (
          // An icon like the ✕ beside it; its word stays for screen readers.
          <CopyButton text={side.answer} className={cn(NOTE_BUTTON, "[&>span]:sr-only")} />
        ) : null
      }
      closeLabel={t("sideQuestion.close")}
      onClose={onClose}
    >
      {side.answer !== null ? (
        <div
          className="scrollbar-muted max-h-[min(40vh,20rem)] overflow-y-auto pr-1"
          // Reachable by Tab, so a long answer scrolls from the keyboard too.
          tabIndex={0}
        >
          <MarkdownRenderer content={side.answer} className="text-sm leading-relaxed text-foreground/90" />
        </div>
      ) : side.error !== null ? (
        <p className="text-sm text-destructive">{side.error}</p>
      ) : (
        <ShimmeringText
          text={t("sideQuestion.answering")}
          color="hsl(var(--muted-foreground))"
          shimmeringColor="hsl(var(--foreground))"
          className="text-sm"
        />
      )}
    </ComposerNote>
  );
}
