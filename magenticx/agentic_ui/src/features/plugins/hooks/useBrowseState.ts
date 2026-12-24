import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useSearchParams } from "react-router-dom";

import type { PluginsFilter, PluginsKind, PluginsSection } from "@/shared/lib/types";
import {
  BROWSE_PARAMS,
  parseFilter,
  parseKind,
  parsePage,
  parseSection,
  writeFilter,
} from "@/features/plugins/lib/browse";
import { loadPluginsShow, savePluginsShow, subscribePluginsShow } from "@/features/plugins/lib/showStorage";

type Edit = (params: URLSearchParams) => void;

/**
 * The Plugins page's browse state (plan 51), kept in the URL so a refresh, a
 * shared link and the browser's Back keep it: the kind tab, the open section,
 * the search words, the filter and the page. What the filter shows (all,
 * installed, the rest) is also remembered in the browser, so it stays on
 * between visits until the user takes it off.
 *
 * - Words and filter replace the history entry (typing is not navigation)
 *   and close the open section: they narrow the whole kind tab.
 * - A kind tab, a section and a page are navigation: each adds an entry, so
 *   Back returns to where the user was.
 * - Any change but a page turn goes back to page 1.
 */
export function useBrowseState() {
  const [params, setParams] = useSearchParams();
  const query = params.get(BROWSE_PARAMS.query) ?? "";
  const remembered = useSyncExternalStore(subscribePluginsShow, loadPluginsShow);
  const kind = parseKind(params);
  const filter = useMemo(() => {
    const parsed = parseFilter(params, remembered);
    // Every connector asks for the same thing, a sign-in: a need picked on another tab means nothing here.
    return kind === "connector" ? { ...parsed, need: "any" as const } : parsed;
  }, [params, remembered, kind]);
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

  /** Narrowing covers the whole kind tab: the section closes, back to page 1. */
  const narrow = (out: URLSearchParams) => {
    out.delete(BROWSE_PARAMS.section);
    out.delete(BROWSE_PARAMS.page);
  };

  const setQuery = useCallback(
    (next: string) =>
      edit((out) => {
        if (next) out.set(BROWSE_PARAMS.query, next);
        else out.delete(BROWSE_PARAMS.query);
        narrow(out);
      }, true),
    [edit],
  );

  const setFilter = useCallback(
    (next: PluginsFilter) => {
      // Only a change of what to show is remembered: picking a need after a
      // link that opened "all" must not take the user's own choice off.
      if (next.show !== filter.show) savePluginsShow(next.show);
      edit((out) => {
        writeFilter(out, next, loadPluginsShow());
        narrow(out);
      }, true);
    },
    [edit, filter.show],
  );

  const setKind = useCallback(
    (next: PluginsKind) =>
      edit((out) => {
        if (next === "mcp") out.delete(BROWSE_PARAMS.kind);
        else out.set(BROWSE_PARAMS.kind, next);
        out.delete(BROWSE_PARAMS.section);
        out.delete(BROWSE_PARAMS.page);
      }, false),
    [edit],
  );

  /** Open a section's full list, or close it (null). */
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

  /** Clear the words and the filter. "Installed" stays on: nothing matching there is about the words. */
  const clearAll = useCallback(() => {
    const show = filter.show === "installed" ? "installed" : "all";
    if (show !== filter.show) savePluginsShow(show);
    edit((out) => {
      out.delete(BROWSE_PARAMS.query);
      writeFilter(out, { need: "any", show }, loadPluginsShow());
      narrow(out);
    }, true);
  }, [edit, filter.show]);

  return { query, setQuery, filter, setFilter, kind, setKind, section, setSection, clearAll, page, setPage };
}
