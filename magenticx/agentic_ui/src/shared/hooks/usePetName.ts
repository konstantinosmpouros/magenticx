import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { PET_NAME } from "@/shared/lib/consts/languages";

/** When it says hello after it appears, and how long the bubble stays. */
const FIRST_MS = 900;
const SAID_MS = 3000;

/**
 * When the platform's pet introduces itself ("Hi, I'm Orbi!", shown in a
 * shared/ui/pet-bubble.tsx): once, shortly after it appears, and again
 * whenever it is hovered or tapped.
 * `quiet` keeps it from saying it (it is disguised, or not on the page yet).
 */
export function usePetName(quiet = false) {
  const { t } = useTranslation("common");
  const [saying, setSaying] = useState(false);
  const [over, setOver] = useState(false);

  useEffect(() => {
    if (quiet) return;
    const start = window.setTimeout(() => setSaying(true), FIRST_MS);
    return () => window.clearTimeout(start);
  }, [quiet]);

  // Both the first time and a hover's end run out by themselves.
  useEffect(() => {
    if (!saying || over) return;
    const end = window.setTimeout(() => setSaying(false), SAID_MS);
    return () => window.clearTimeout(end);
  }, [saying, over]);

  const onPointerEnter = useCallback(() => {
    setOver(true);
    setSaying(true);
  }, []);
  const onPointerLeave = useCallback(() => setOver(false), []);

  return { line: saying && !quiet ? t("pet.hello", { pet: PET_NAME }) : null, handlers: { onPointerEnter, onPointerLeave } };
}
