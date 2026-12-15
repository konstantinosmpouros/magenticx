import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Companion } from "@/shared/ui/companion";

/**
 * The bridge between sending and the agent's first signal: the small pet, thinking,
 * where the answer will start (the empty reply row collapses meanwhile, see
 * ChatMessage). When the first content arrives it fades out in place — popped
 * out of the layout, so the answer takes its spot while it goes — and the
 * answer's own entrance plays over it.
 *
 * It waits visibly: 32px so its liquid shader runs (a smaller pet shows a
 * still image), compact and thinking so it bobs, sways and ponders with a
 * ring breathing around it (styles/companion.css § Compact thinking), and
 * three dots pulse beside it.
 */
export function AiTransitionIndicator({ visible }: { visible: boolean }) {
  const { t } = useTranslation("chat");
  const rm = useReducedMotion() ?? false;
  return (
    <AnimatePresence mode="popLayout">
      {visible ? (
        <motion.div
          key="ai-transition"
          role="status"
          aria-label={t("body.waitingReply")}
          className="flex justify-start"
          initial={{ opacity: 0, scale: rm ? 1 : 0.8 }}
          animate={{
            opacity: 1,
            scale: 1,
            transition: { duration: 0.3, ease: [0.22, 1, 0.36, 1] },
          }}
          exit={{
            opacity: 0,
            scale: rm ? 1 : 0.85,
            transition: { duration: rm ? 0.12 : 0.28, ease: "easeIn" },
          }}
        >
          <Companion compact dots state="thinking" size={32} />
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
