/**
 * A link still being written, as its text alone.
 *
 * Until a link's address is whole, Streamdown closes it with a placeholder of
 * its own, which its `rehype-harden` then takes for an address that is not
 * allowed and marks "[blocked]". Only that exact placeholder is read here, and
 * it becomes no link at all: every address someone wrote still goes through the
 * hardening.
 */
import type { Link, Root } from "mdast";
import { SKIP, visit } from "unist-util-visit";

import { UNFINISHED_LINK } from "@/shared/lib/streaming-markdown";

export function remarkUnfinishedLinks() {
  return (tree: Root) =>
    visit(tree, "link", (node: Link, index, parent) => {
      if (node.url !== UNFINISHED_LINK || !parent || index === undefined) return;
      parent.children.splice(index, 1, ...node.children);
      return [SKIP, index + node.children.length];
    });
}
