/**
 * Live pages: the address one version opens at, and the version's files as a
 * zip. The bridge checks the session and that the conversation is the
 * caller's. The address carries a token of its own (the page's frame has no
 * cookie) and expires, so it is asked for with a CSRF-protected POST and kept
 * in memory only: never in our URL, in storage or in a log.
 */
import type { LivePageAddress, LivePageTarget } from "../types";
import { getFilenameFromDisposition } from "../download";
import { requestRaw } from "../http";
import { i18n } from "../i18n";
import { LivePageAddressSchema } from "../schemas";
import { LIVE_PAGES_BASE_PATH } from "./paths";

const pageUrl = ({ userId, conversationId, versionId }: LivePageTarget, action: "open" | "zip"): string =>
  `${LIVE_PAGES_BASE_PATH}/${[userId, conversationId, versionId].map(encodeURIComponent).join("/")}/${action}`;

/**
 * Where a version is served now. Parsed strictly, in production too: an answer
 * that is not an address of ours must never reach a frame.
 */
export async function openLivePage(target: LivePageTarget, signal?: AbortSignal): Promise<LivePageAddress> {
  const res = await requestRaw(pageUrl(target, "open"), {
    method: "POST",
    csrf: true,
    fallbackMessage: i18n.t("common:errors.api.failedOpenPage"),
    signal,
  });
  return LivePageAddressSchema.parse(await res.json());
}

/** The version's files with the uploads it shows, in one zip (50 MB at most). */
export async function downloadLivePage(
  target: LivePageTarget,
  fallbackName: string,
): Promise<{ blob: Blob; filename: string }> {
  const res = await requestRaw(pageUrl(target, "zip"), {
    accept: null,
    fallbackMessage: i18n.t("common:errors.api.failedDownloadPage"),
  });
  return {
    blob: await res.blob(),
    filename: getFilenameFromDisposition(res.headers.get("Content-Disposition"), fallbackName),
  };
}
