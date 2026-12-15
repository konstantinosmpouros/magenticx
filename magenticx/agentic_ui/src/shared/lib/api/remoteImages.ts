/**
 * Images from other sites in the chat (an answer's `![…](https://…)`). The
 * bridge fetches them through the egress proxy, so the page keeps loading
 * images from its own origin only and the site never learns who is reading.
 *
 * - `remoteImageUrl`: where such an image is displayed from while there is no
 *   saved answer to keep it on (an answer still being written, a thought).
 *   Session-cookie auth, the user's own id in the path; 404 when the image
 *   cannot be shown (the chat keeps a link).
 * - `saveRemoteImage`: keep the image on a saved answer, as an attachment with
 *   its URL, so the conversation shows it from then on without asking again.
 */
import type { AttachmentOut } from "../types";
import { ApiError, requestJson } from "../http";
import { WireObjectSchema } from "../schemas";
import { transformAttachment } from "../consts/transforms/message";
import { REMOTE_IMAGES_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

export function remoteImageUrl(userId: string, url: string): string {
  return `${REMOTE_IMAGES_BASE_PATH}/${encodeURIComponent(userId)}?url=${encodeURIComponent(url)}`;
}

/**
 * Statuses that mean "there is no image to keep", for good: 404 the site has
 * no usable image, 422 the URL is not in that answer or is not allowed. The
 * caller shows the link chip and does not ask again. Anything else (429, a
 * network failure) throws: it may work later.
 */
const NO_IMAGE_STATUSES = [404, 422];

/**
 * Save the image at `url` on the answer `messageId` (`POST
 * /remote-images/{userId}/messages/{conversationId}/{messageId}`). Idempotent
 * on the bridge: asking twice answers the same attachment. Resolves to the
 * saved attachment, or null when there is no image to keep (see
 * `NO_IMAGE_STATUSES`, or an answer that is not a saved remote image).
 */
export async function saveRemoteImage(
  userId: string,
  conversationId: string,
  messageId: string,
  url: string,
): Promise<AttachmentOut | null> {
  const segments = [userId, conversationId, messageId].map(encodeURIComponent);
  try {
    const data = await requestJson(
      `${REMOTE_IMAGES_BASE_PATH}/${segments[0]}/messages/${segments[1]}/${segments[2]}`,
      {
        method: "POST",
        csrf: true,
        body: { url },
        schema: WireObjectSchema,
        fallbackMessage: i18n.t("common:errors.api.failedSaveImage"),
      },
    );
    const attachment = transformAttachment(data);
    // Shown from its blob, matched by its URL: without both it is not one.
    return attachment.origin === "remote_image" && attachment.blobId && attachment.sourceUrl
      ? attachment
      : null;
  } catch (error) {
    if (error instanceof ApiError && NO_IMAGE_STATUSES.includes(error.status)) return null;
    throw error;
  }
}
