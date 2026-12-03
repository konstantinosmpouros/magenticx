/**
 * The answer an image in Markdown sits in (`MessageImages`), for
 * `MarkdownImage`: with it, a picture from another site is saved on the answer
 * once and shown from the conversation ever after. Provided by the chat around
 * an assistant message's own text only; a thought, a tool's output, a preview
 * or a public share provides nothing, and its images are displayed as before.
 *
 * A context, like the canvas opener: the renderer that draws the image
 * (`shared/ui`) cannot know which message it belongs to, and the chat that
 * knows cannot reach into the Markdown.
 */
import { createContext } from "react";

import type { MessageImages } from "./types";

export const MessageImagesContext = createContext<MessageImages | null>(null);

/**
 * The key a remote image is matched by: its URL as the browser normalises it
 * (`URL.href`), so `![…](https://Example.com/a b.png)` in the text finds the
 * attachment saved with `https://example.com/a%20b.png`. Null for anything
 * that is not an http(s) URL.
 */
export function remoteImageKey(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}
