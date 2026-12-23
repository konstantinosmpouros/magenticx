import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { PET_NAME } from "@/shared/lib/consts/languages";

/** Set once it has said hello in this tab: a reload or another new chat stays silent. */
const STORAGE_KEY = "mx_pet_hello";
/** When it says hello after it appears, and how long the bubble stays. */
const FIRST_MS = 900;
const SAID_MS = 3000;

/** The fallback where sessionStorage is blocked: once per page load. */
let said = false;

function hasSaidHello(): boolean {
  try {
    return said || window.sessionStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return said;
  }
}

function markSaid() {
  said = true;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, "1");
  } catch {
    // Storage blocked: the copy in memory carries on.
  }
}

/**
 * What the platform's pet says when the user comes in ("Hi, I'm Orbi!", shown
 * in a shared/ui/pet-bubble.tsx), or null: once per visit (a browser tab),
 * shortly after it first appears, never again in that visit. `quiet` holds it
 * back (it is disguised, or not on the page yet) without using up its turn.
 */
export function usePetHello(quiet = false): string | null {
  const { t } = useTranslation("common");
  const [saying, setSaying] = useState(false);

  useEffect(() => {
    if (quiet || hasSaidHello()) return;
    const start = window.setTimeout(() => {
      markSaid();
      setSaying(true);
    }, FIRST_MS);
    return () => window.clearTimeout(start);
  }, [quiet]);

  useEffect(() => {
    if (!saying) return;
    const end = window.setTimeout(() => setSaying(false), SAID_MS);
    return () => window.clearTimeout(end);
  }, [saying]);

  return saying && !quiet ? t("pet.hello", { pet: PET_NAME }) : null;
}
