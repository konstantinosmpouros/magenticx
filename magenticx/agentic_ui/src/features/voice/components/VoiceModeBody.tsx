import { useEffect, useRef, useState } from "react";
import { Radio } from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";
import type { Variants } from "framer-motion";
import { usePetName } from "@/shared/hooks/usePetName";
import { Companion } from "@/shared/ui/companion";
import { PetBubble } from "@/shared/ui/pet-bubble";
import { useVoiceLevel } from "@/features/voice/hooks/useVoiceLevel";
import { petStateForVoice } from "@/features/voice/lib/voicePet";
import { PET_NAME, REALTIME_VOICES, type RealtimeVoice } from "@/shared/lib/consts";
import type { Agent, VoiceModeStatus } from "@/shared/lib/types";

type VoiceModeBodyProps = {
  status: VoiceModeStatus;
  muted: boolean;
  currentAgent?: Agent | null;
  errorMessage?: string | null;
  /** The live audio, so the pet reacts to the voices (useVoiceLevel). */
  micStream?: MediaStream | null;
  replyStream?: MediaStream | null;
  /** The voice it speaks with: the pet talks that voice's way. */
  voice?: RealtimeVoice;
};

/** How long the pet cheers when the session comes up. */
const GREETING_MS = 1400;

/** The status pill's i18n key (voice namespace), resolved at render. */
const statusLabelKey = (status: VoiceModeStatus, muted: boolean) => {
  if (muted) return "status.muted" as const;
  if (status === "connecting") return "status.connecting" as const;
  if (status === "listening") return "status.listening" as const;
  if (status === "thinking") return "status.thinking" as const;
  if (status === "speaking") return "status.speaking" as const;
  if (status === "error") return "status.error" as const;
  return "status.idle" as const;
};

const EASE = [0.22, 1, 0.36, 1] as const;

// Driven by the panel that swaps the chat and voice surfaces (ChatView's
// `hidden` / `shown` / `exit`): the pet scales in first, then the status, the
// name and the line under it; leaving, they go in reverse, quicker. Reduced
// motion: a plain fade.
const petVariants: Variants = {
  hidden: { opacity: 0, scale: 0.82 },
  shown: { opacity: 1, scale: 1, transition: { duration: 0.5, ease: EASE } },
  exit: { opacity: 0, scale: 0.9, transition: { duration: 0.22, ease: "easeIn" } },
};
const textVariants: Variants = {
  hidden: { opacity: 0, y: 8 },
  shown: { opacity: 1, y: 0, transition: { duration: 0.36, ease: EASE } },
  exit: { opacity: 0, y: -4, transition: { duration: 0.16, ease: "easeIn" } },
};
const fadeVariants: Variants = {
  hidden: { opacity: 0 },
  shown: { opacity: 1, transition: { duration: 0.15 } },
  exit: { opacity: 0, transition: { duration: 0.12 } },
};
const stackVariants: Variants = {
  shown: { transition: { staggerChildren: 0.06 } },
  exit: { transition: { staggerChildren: 0.03, staggerDirection: -1 } },
};

export default function VoiceModeBody({
  status,
  muted,
  currentAgent,
  errorMessage,
  micStream = null,
  replyStream = null,
  voice,
}: VoiceModeBodyProps) {
  const { t } = useTranslation("voice");
  const voiceLabel = REALTIME_VOICES.find((v) => v.id === voice)?.label;
  const baseStatusLabel = t(statusLabelKey(status, muted));
  const statusLabel =
    status === "speaking" && voiceLabel
      ? t("status.withVoice", { status: baseStatusLabel, voice: voiceLabel })
      : baseStatusLabel;
  const rm = useReducedMotion() ?? false;
  const item = rm ? fadeVariants : textVariants;
  const name = usePetName();

  // The pet follows the voices: its mouth with the reply, its arcs with the
  // user's microphone, its halo with both (written to --voice-level here).
  const levelRef = useRef<HTMLDivElement>(null);
  const reactive = useVoiceLevel({
    status,
    muted,
    micStream,
    replyStream,
    targetRef: levelRef,
    enabled: !rm,
  });

  // A short cheer when the session comes up (connecting, then listening), so
  // the user sees it is ready before speaking.
  const previousStatus = useRef(status);
  const [greeting, setGreeting] = useState(false);
  useEffect(() => {
    const cameUp = previousStatus.current === "connecting" && status === "listening";
    previousStatus.current = status;
    if (!cameUp) return;
    setGreeting(true);
    const timer = window.setTimeout(() => setGreeting(false), GREETING_MS);
    return () => window.clearTimeout(timer);
  }, [status]);
  const petState = greeting && status === "listening" ? "happy" : petStateForVoice(status, muted);

  return (
    // The pet's halo reaches well past its body, and this box clips (it sits
    // right under the chat header). The mask fades the halo out before either
    // edge, so it never ends in a hard line; on a short window the pet also
    // shrinks with the height, leaving the halo room.
    <div className="flex flex-1 min-h-0 items-center justify-center overflow-hidden px-6 py-10 [mask-image:linear-gradient(to_bottom,transparent,#000_3.5rem,#000_calc(100%-2.5rem),transparent)]">
      <motion.div
        variants={rm ? undefined : stackVariants}
        className="flex w-full max-w-2xl flex-col items-center text-center"
      >
        <motion.div ref={levelRef} variants={rm ? fadeVariants : petVariants} className="relative" {...name.handlers}>
          <Companion
            state={petState}
            voice={voice}
            glow
            reactive={reactive}
            label={PET_NAME}
            className="size-[clamp(11rem,min(44vw,36vh),18rem)]"
          />
          <PetBubble line={name.line} reduce={rm} />
        </motion.div>

        <div className="mt-1 space-y-1.5">
          <motion.div
            variants={item}
            className="inline-flex items-center gap-2 rounded-full border border-border/60 bg-background/70 px-3 py-1 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
          >
            <Radio size={13} className={status === "speaking" ? "text-primary" : undefined} />
            {statusLabel}
          </motion.div>
          <motion.h2
            variants={item}
            className="text-2xl font-semibold tracking-tight text-foreground"
          >
            {currentAgent?.name || t("body.title")}
          </motion.h2>
          <motion.p variants={item} className="mx-auto max-w-md text-sm text-muted-foreground">
            {status === "error"
              ? errorMessage || t("body.unavailable")
              : currentAgent?.description || t("body.hint")}
          </motion.p>
        </div>
      </motion.div>
    </div>
  );
}
