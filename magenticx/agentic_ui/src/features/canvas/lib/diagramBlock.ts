/** Which blocks of a document are diagrams: a fenced code block whose language is Mermaid. */
import { KEYS, type TElement } from "platejs";

import { isDiagramLanguage } from "@/shared/lib/mermaid";

export const isDiagramBlock = (block: TElement): boolean =>
  block.type === KEYS.codeBlock && isDiagramLanguage(block.lang);
