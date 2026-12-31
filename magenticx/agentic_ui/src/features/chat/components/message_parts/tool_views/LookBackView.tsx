/**
 * What the agent found when it looked at the earlier part of this chat: each
 * passage as a quote, with who said it and when. Never the kept file, a
 * message's number or a tool's output (`lib/lookBack`).
 */
import { useTranslation } from "react-i18next";

import { parseLookBack } from "@/features/chat/lib/lookBack";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { COMPACT_MARKDOWN } from "@/shared/lib/consts";
import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import { Quiet } from "./FileParts";

export function LookBackView({ result }: { result: string | undefined }) {
  const { t } = useTranslation("chat");
  const format = useFormatters();
  const found = parseLookBack(result);
  if (!found) return null;
  if (!found.passages.length) return <Quiet>{t(found.compacted ? "lookBack.nothingFound" : "lookBack.allInView")}</Quiet>;
  return (
    <ul className="min-w-0 space-y-3 rounded-md bg-muted/40 px-3 py-2 text-foreground text-xs">
      {found.passages.map(({ who, when, text }, index) => (
        <li key={index} className="min-w-0">
          <p className="truncate text-muted-foreground">
            {[t(`lookBack.who.${who}`), when ? format.dateTime(when) : null].filter(Boolean).join(" · ")}
          </p>
          {text ? (
            <blockquote className="mt-1 border-border border-l-2 pl-2.5">
              <MarkdownRenderer className={COMPACT_MARKDOWN} content={text} />
            </blockquote>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
