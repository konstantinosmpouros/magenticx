import { useContext } from "react";

import { MessageImagesContext } from "@/shared/lib/messageImages";
import type { MessageImages } from "@/shared/lib/types";

/**
 * The answer this Markdown image sits in, or null outside an answer's own text
 * (a thought, a preview, a public share), where images are only displayed.
 */
export function useMessageImages(): MessageImages | null {
  return useContext(MessageImagesContext);
}
