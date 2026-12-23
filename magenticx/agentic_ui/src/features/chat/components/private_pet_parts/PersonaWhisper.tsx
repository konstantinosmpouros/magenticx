import { useTranslation } from "react-i18next";

import type { PersonaLineKey } from "@/features/chat/lib/privatePersonas";
import { PetBubble } from "@/shared/ui/pet-bubble";

type PersonaWhisperProps = {
  /** The line to show, as its catalogue key (null: none). A new line replaces the old one. */
  line: string | null;
  reduce: boolean;
};

/** The persona's whisper: one short line in the pet's bubble. */
export function PersonaWhisper({ line, reduce }: PersonaWhisperProps) {
  const { t } = useTranslation("chat");
  return <PetBubble line={line ? t(line as PersonaLineKey) : null} reduce={reduce} />;
}
