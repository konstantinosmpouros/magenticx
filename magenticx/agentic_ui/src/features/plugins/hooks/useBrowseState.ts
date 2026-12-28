import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";

import type { PluginsKind, PluginsSection } from "@/shared/lib/types";
import { BROWSE_PARAMS, parseKind, parsePage, parseSection } from "@/features/plugins/lib/browse";

type Edit = (params: URLSearchParams) => void;

/**
 * The Plugins page's list state (plans 51 and 58), kept in the URL so a
 * refresh, a shared link and the browser's Back keep it: the tab, the full
 * list a "See all" opened, the search words and the page.
 *
 * - The words replace the history entry (typing is not navigation) and close
 *   the open list: they search the whole tab.
 * - A tab, a "See all" and a page are navigation: each adds an entry, so Back
 *   returns to where the user was.
 * - Any change but a page turn goes back to page 1.
 */
export function useBrowseState() {
  const [params, setParams] = useSearchParams();
  const query = params.get(BROWSE_PARAMS.query) ?? "";
  const kind = parseKind(params);
  const section = parseSection(params);
  const page = parsePage(params);

  const edit = useCallback(
    (change: Edit, replace: boolean) =>
      setParams(
        (current) => {
          const out = new URLSearchParams(current);
          change(out);
          return out;
        },
        { replace },
      ),
    [setParams],
  );

  const setQuery = useCallback(
    (next: string) =>
      edit((out) => {
        if (next) out.set(BROWSE_PARAMS.query, next);
        else out.delete(BROWSE_PARAMS.query);
        out.delete(BROWSE_PARAMS.section);
        out.delete(BROWSE_PARAMS.page);
      }, true),
    [edit],
  );

  const setKind = useCallback(
    (next: PluginsKind) =>
      edit((out) => {
        if (next === "connector") out.delete(BROWSE_PARAMS.kind);
        else out.set(BROWSE_PARAMS.kind, next);
        out.delete(BROWSE_PARAMS.section);
        out.delete(BROWSE_PARAMS.page);
      }, false),
    [edit],
  );

  /** Open a full list, or close it (null). */
  const setSection = useCallback(
    (next: PluginsSection | null) =>
      edit((out) => {
        if (next) out.set(BROWSE_PARAMS.section, next);
        else out.delete(BROWSE_PARAMS.section);
        out.delete(BROWSE_PARAMS.page);
      }, false),
    [edit],
  );

  /** Go to a page; page 1 leaves the parameter out. `replace` corrects a page past the end. */
  const setPage = useCallback(
    (next: number, options?: { replace?: boolean }) =>
      edit((out) => {
        if (next > 1) out.set(BROWSE_PARAMS.page, String(next));
        else out.delete(BROWSE_PARAMS.page);
      }, options?.replace ?? false),
    [edit],
  );

  return { query, setQuery, kind, setKind, section, setSection, page, setPage };
}
