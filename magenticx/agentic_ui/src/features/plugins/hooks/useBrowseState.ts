import { useCallback, useMemo } from "react";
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
import { TAB_PARAM } from "@/features/plugins/lib/routes";

type Edit = (params: URLSearchParams) => void;

/**
 * The Plugins page's browse state (plan 51), kept in the URL so a refresh, a
 * shared link and the browser's Back keep it: the kind tab (shared by Browse
 * and Installed), the open section, the search words, the filter and the page.
 *
 * - Words and filter replace the history entry (typing is not navigation),
 *   bring Browse forward and close the open section: they narrow the whole
 *   kind tab into one list.
 * - A kind tab, a section and a page are navigation: each adds an entry, so
 *   Back returns to where the user was.
 * - Any change but a page turn goes back to page 1.
 */
export function useBrowseState() {
  const [params, setParams] = useSearchParams();
  const query = params.get(BROWSE_PARAMS.query) ?? "";
  const filter = useMemo(() => parseFilter(params), [params]);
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

  /** Narrowing is browsing: Browse comes forward, the section closes, page 1. */
  const narrow = (out: URLSearchParams) => {
    out.delete(TAB_PARAM);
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
    (next: PluginsFilter) =>
      edit((out) => {
        writeFilter(out, next);
        narrow(out);
      }, true),
    [edit],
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

  /** Clear the words and every filter choice. */
  const clearAll = useCallback(
    () =>
      edit((out) => {
        for (const key of [BROWSE_PARAMS.query, BROWSE_PARAMS.need, BROWSE_PARAMS.hide, BROWSE_PARAMS.page]) {
          out.delete(key);
        }
      }, true),
    [edit],
  );

  return { query, setQuery, filter, setFilter, kind, setKind, section, setSection, clearAll, page, setPage };
}
