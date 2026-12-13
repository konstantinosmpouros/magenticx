import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";

import type { PluginsFilter } from "@/shared/lib/types";
import { BROWSE_PARAMS, NO_FILTER, parseFilter, parsePage, withFilter } from "@/features/plugins/lib/browse";

/**
 * Browse's search words, filter and page (plan 51), kept in the URL so a
 * refresh, a shared link and the browser's Back keep them. A word or filter
 * change replaces the history entry (typing is not navigation) and goes back
 * to page 1, since the old page number means nothing for a new list. Paging
 * is navigation, so it adds an entry and Back returns to the previous page.
 */
export function useBrowseState() {
  const [params, setParams] = useSearchParams();
  const query = params.get(BROWSE_PARAMS.query) ?? "";
  const filter = useMemo(() => parseFilter(params), [params]);
  const page = parsePage(params);

  const setQuery = useCallback(
    (next: string) =>
      setParams(
        (current) => {
          const out = new URLSearchParams(current);
          if (next) out.set(BROWSE_PARAMS.query, next);
          else out.delete(BROWSE_PARAMS.query);
          out.delete(BROWSE_PARAMS.page);
          return out;
        },
        { replace: true },
      ),
    [setParams],
  );

  const setFilter = useCallback(
    (next: PluginsFilter) =>
      setParams(
        (current) => {
          const out = withFilter(current, next);
          out.delete(BROWSE_PARAMS.page);
          return out;
        },
        { replace: true },
      ),
    [setParams],
  );

  /** Go to a page; page 1 leaves the parameter out. `replace` corrects a page past the end. */
  const setPage = useCallback(
    (next: number, options?: { replace?: boolean }) =>
      setParams(
        (current) => {
          const out = new URLSearchParams(current);
          if (next > 1) out.set(BROWSE_PARAMS.page, String(next));
          else out.delete(BROWSE_PARAMS.page);
          return out;
        },
        { replace: options?.replace ?? false },
      ),
    [setParams],
  );

  /** Clear the words and every filter choice, the group tab included. */
  const clearAll = useCallback(
    () =>
      setParams(
        (current) => {
          const out = withFilter(current, NO_FILTER);
          out.delete(BROWSE_PARAMS.query);
          out.delete(BROWSE_PARAMS.page);
          return out;
        },
        { replace: true },
      ),
    [setParams],
  );

  return { query, setQuery, filter, setFilter, clearAll, page, setPage };
}
