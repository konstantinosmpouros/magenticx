import { useState } from "react";
import { useLocation } from "react-router-dom";

/**
 * The `initial` of a page's entrance animation (the pages that slide in over
 * the chat: Plugins, Agents, Artifacts, Automations, Workflows).
 *
 * The entrance is for arriving from inside the app. On the app's first load
 * (a refresh, or a link opened in a new tab) there is nothing to slide in
 * over: playing it then showed the chat through a half-transparent, slightly
 * scaled page — text blurred by the scale — and an interrupted entrance could
 * leave it there. React Router gives the first location of a page load the
 * key `"default"`, so that one mount paints the page at rest (`false`).
 *
 * Read once at mount: a later query change on the same page never replays it.
 */
export function usePageEntrance(): "hidden" | false {
  const { key } = useLocation();
  const [initial] = useState<"hidden" | false>(() => (key === "default" ? false : "hidden"));
  return initial;
}
