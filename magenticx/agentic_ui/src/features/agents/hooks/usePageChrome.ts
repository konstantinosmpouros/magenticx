import { useEffect } from "react";

import { PRODUCT_NAME } from "@/shared/lib/consts";

/*
 * No "Esc leaves the page" here: a routed page is never closed by Esc (the
 * app-wide rule, `shared/lib/shortcuts.ts` "ui.escape"). Esc closes only the
 * overlay on top; with none open it does nothing.
 */

/**
 * The browser tab's title while a page is open. Not restored on unmount: the
 * route container (AgentsView) restores the chat's title when the section is
 * left, which a page cannot do reliably — moving between two Agents pages
 * mounts the next before the last has gone.
 */
export function usePageTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · ${PRODUCT_NAME}`;
  }, [title]);
}
