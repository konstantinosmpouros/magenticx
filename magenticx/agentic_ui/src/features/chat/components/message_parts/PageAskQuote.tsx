/**
 * The part of a live page a user message is about (the page's ask bar), over
 * the message's words: "Button “Food” in Category". Where the conversation's
 * pages are at hand, pressing it opens that version of the page; in a share it
 * only says what the words meant.
 */
import { useTranslation } from "react-i18next";

import { pageAskQuote } from "@/features/livepages/lib/pageAsk";
import { useLivePages } from "@/features/livepages/lib/livePagesContext";
import type { PageAskRef } from "@/shared/lib/types";

import { QuotedPassage } from "./QuotedPassage";

export function PageAskQuote({ ask, className }: { ask: PageAskRef; className?: string }) {
  const { t } = useTranslation("livepages");
  const pages = useLivePages();
  const text = pageAskQuote(t, ask);
  return (
    <QuotedPassage
      text={text}
      className={className}
      open={
        pages
          ? {
              label: t("ask.open", { title: ask.title, version: ask.version, part: text }),
              run: (pressed) => pages.open(ask.versionId, pressed),
            }
          : undefined
      }
    />
  );
}
