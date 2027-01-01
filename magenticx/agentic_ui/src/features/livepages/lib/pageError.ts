/**
 * The request "Ask to fix" puts in the message box: what is wrong in the
 * reader's words and, where the page said something useful, its own words for
 * the agent. Pure; words come from the `livepages` catalogue.
 */
import { i18n } from "@/shared/lib/i18n";
import type { LivePageError } from "@/shared/lib/types";

/** All a browser tells of an error in a script it holds foreign: nothing to go by. */
const NO_DETAILS = /^script error\.?$/i;

export function fixRequest(title: string, { message, file, line }: LivePageError): string {
  const ask = i18n.t("livepages:trouble.request", { title });
  if (!message || NO_DETAILS.test(message)) return ask;
  const said =
    file && line
      ? i18n.t("livepages:trouble.saidFileLine", { message, file, line })
      : file
        ? i18n.t("livepages:trouble.saidFile", { message, file })
        : line
          ? i18n.t("livepages:trouble.saidLine", { message, line })
          : i18n.t("livepages:trouble.said", { message });
  return `${ask}\n${said}`;
}
