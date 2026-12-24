import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";

/**
 * The end of a list row whose item is already installed: "✓ Installed" ("✓ Connected" for a connector), or
 * "Needs you" when it cannot run until the user does something (a sign-in, a
 * tool change to review). `title` says more on hover, e.g. that it was added
 * by its URL.
 */
export function InstalledMark({
  needsYou = false,
  connected = false,
  title,
}: {
  needsYou?: boolean;
  /** A connector: the user is signed in, rather than has it installed. */
  connected?: boolean;
  title?: string;
}) {
  const { t } = useTranslation("plugins");
  return needsYou ? (
    <span title={title} className="inline-flex items-center gap-1.5 text-xs font-medium text-warning">
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-warning" />
      {t("browse.needsYou")}
    </span>
  ) : (
    <span title={title} className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
      <Check className="h-3.5 w-3.5 text-success" aria-hidden />
      {connected ? t("connectors.connected") : t("browse.installed")}
    </span>
  );
}
