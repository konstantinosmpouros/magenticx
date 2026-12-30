/**
 * Links to the app's own pages, past Streamdown's hardening.
 *
 * Its `rehype-harden` turns every link without a domain into "[blocked]". The
 * ones `appLinks.ts` knows become an element of their own here, before that
 * step, so nothing is loosened for any other link. The element's component
 * (`response.tsx`) checks the address again: raw HTML could name it too.
 */
import type { Link, Root } from "mdast";
import { visit } from "unist-util-visit";

import { isAppLink, isGuideLink } from "@/shared/lib/appLinks";

/** The element the renderer maps to its component; never a real HTML tag. */
export const APP_LINK_ELEMENT = "mx-app-link";

export function remarkAppLinks() {
  return (tree: Root) =>
    visit(tree, "link", (node: Link) => {
      if (!isAppLink(node.url) && !isGuideLink(node.url)) return;
      node.data = { ...node.data, hName: APP_LINK_ELEMENT, hProperties: { href: node.url } };
    });
}
