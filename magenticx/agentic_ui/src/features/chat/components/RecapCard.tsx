import { useTranslation } from "react-i18next";

import { ComposerNote } from "@/features/chat/components/ComposerNote";
import type { Recap } from "@/features/chat/hooks/useRecap";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";

/** Where an old conversation was left, said by the agent over the composer. */
export function RecapCard({ recap, onClose }: { recap: Recap; onClose: () => void }) {
  const { t } = useTranslation("chat");
  const format = useFormatters();
  return (
    <ComposerNote
      label={t("recap.title")}
      heading={`${t("recap.title")} · ${format.relative(recap.leftAt)}`}
      mood="speaking"
      closeLabel={t("recap.close")}
      onClose={onClose}
    >
      <MarkdownRenderer content={recap.text} className="text-sm leading-relaxed text-foreground/90" />
    </ComposerNote>
  );
}
