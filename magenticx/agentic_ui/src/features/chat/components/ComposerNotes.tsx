import { AnimatePresence } from "framer-motion";

import { RecapCard } from "@/features/chat/components/RecapCard";
import { SideAnswerCard } from "@/features/chat/components/SideAnswerCard";
import type { Recap } from "@/features/chat/hooks/useRecap";
import type { SideQuestion } from "@/features/chat/hooks/useSideQuestion";

type ComposerNotesProps = {
  side: SideQuestion | null;
  onCloseSide: () => void;
  recap: Recap | null;
  onCloseRecap: () => void;
};

/** What the agent says beside the conversation, one note at a time: a `/btw` answer before a recap. */
export function ComposerNotes({ side, onCloseSide, recap, onCloseRecap }: ComposerNotesProps) {
  return (
    <AnimatePresence initial={false} mode="wait">
      {side ? (
        <SideAnswerCard key="side-answer" side={side} onClose={onCloseSide} />
      ) : recap ? (
        <RecapCard key="recap" recap={recap} onClose={onCloseRecap} />
      ) : null}
    </AnimatePresence>
  );
}
