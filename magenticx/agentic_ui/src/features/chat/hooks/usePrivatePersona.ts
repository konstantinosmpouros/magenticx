/**
 * The persona the new chat's pet wears in a private chat (null outside one).
 *
 * Switching Private mode on starts a new private chat: a random persona,
 * never the one the last private chat wore (features/chat/lib/privatePersona.ts).
 * While that chat stays open the persona stays too: a re-render, or a remount
 * of the composer (a page over the chat, a reload), resumes the stored pick.
 * Switching it off (or the app leaving the chat, which turns it off) ends the
 * chat; its persona is remembered only so the next one differs.
 *
 * Mounted by the composer (ChatInputBar), which stays mounted while the
 * greeting comes and goes, so it sees every switch.
 */
import { useEffect, useRef, useState } from "react";

import { endPrivatePersona, resumePrivatePersona, startPrivatePersona } from "@/features/chat/lib/privatePersona";
import type { PrivatePersonaId } from "@/shared/lib/types";

export function usePrivatePersona(isPrivateMode: boolean): PrivatePersonaId | null {
  const [persona, setPersona] = useState<PrivatePersonaId | null>(() => (isPrivateMode ? resumePrivatePersona() : null));
  const wasPrivate = useRef(isPrivateMode);

  useEffect(() => {
    if (wasPrivate.current === isPrivateMode) {
      // Mounted outside private mode: any private chat left open is over.
      if (!isPrivateMode) endPrivatePersona();
      return;
    }
    wasPrivate.current = isPrivateMode;
    if (isPrivateMode) {
      setPersona(startPrivatePersona());
    } else {
      endPrivatePersona();
      setPersona(null);
    }
  }, [isPrivateMode]);

  // The render that switches private off already shows no persona.
  return isPrivateMode ? persona : null;
}
