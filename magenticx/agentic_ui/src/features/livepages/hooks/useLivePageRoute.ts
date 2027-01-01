import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";

import { CANVAS_DOC_PARAM } from "@/shared/lib/canvasDocuments";
import { LIVE_PAGE_PARAM, LIVE_PAGE_VERSION_ID } from "@/shared/lib/livePages";

/**
 * The open live page, kept in the URL (`/c/:id?page=<versionId>`) so a reload
 * opens it again. It has the canvas's place beside the chat: opening one takes
 * the other out of the URL in the same change. Opening pushes a history entry
 * (Back closes it), another version replaces it.
 */
export function useLivePageRoute() {
  const [searchParams, setSearchParams] = useSearchParams();
  const raw = searchParams.get(LIVE_PAGE_PARAM);
  const versionId = raw && LIVE_PAGE_VERSION_ID.test(raw) ? raw : null;

  const show = useCallback(
    (next: string, replace: boolean) =>
      setSearchParams(
        (current) => {
          const params = new URLSearchParams(current);
          params.delete(CANVAS_DOC_PARAM);
          params.set(LIVE_PAGE_PARAM, next);
          return params;
        },
        { replace },
      ),
    [setSearchParams],
  );

  return {
    versionId,
    open: useCallback((next: string) => show(next, false), [show]),
    switchTo: useCallback((next: string) => show(next, true), [show]),
  };
}
