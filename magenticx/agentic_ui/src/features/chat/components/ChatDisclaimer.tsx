import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";

import { cn } from "@/shared/lib/utils";

// At the foot of every chat screen; the wording is the `misc.disclaimer` key.

/**
 * The disclaimer, pinned to the bottom edge of the chat card: the last row of
 * its column, under the composer (or the voice bar, or an approval). Outside
 * the messages' scroll area and the composer's lift, so it never scrolls, never
 * rises with the empty screen's composer, and never covers the messages, the
 * suggestions or the "/" menu. Plain text, not a tooltip; clears the home
 * indicator on phones, where the card is full-bleed.
 */
export function ChatDisclaimer({
  className,
  children,
}: {
  className?: string;
  /** Another line in the same place (the agent builder's Try it says what it runs). */
  children?: ReactNode;
}) {
  const { t } = useTranslation("chat");
  return (
    <p
      className={cn(
        "mx-auto w-full max-w-3xl shrink-0 px-4 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-center text-xs text-muted-foreground",
        className,
      )}
    >
      {children ?? t("misc.disclaimer")}
    </p>
  );
}
