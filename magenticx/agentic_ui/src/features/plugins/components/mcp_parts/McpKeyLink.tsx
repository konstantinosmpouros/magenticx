import { ExternalLink } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";

/**
 * "Get your <vendor> key": the vendor's own page for an API key, under a
 * catalogue server's key field (plan 46, optional keys). Written here rather
 * than taken from a kit because it is one styled external link: the URL comes
 * from the catalogue (an https URL the API mapping already checked), and it
 * opens in a new tab with no opener or referrer.
 */
export function McpKeyLink({ name, url, className }: { name: string; url: string | null; className?: string }) {
  const { t } = useTranslation("plugins");
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "relative inline-flex items-center gap-1 rounded text-xs font-medium text-primary underline-offset-2 hover:underline focus-ring after:absolute after:-inset-2 after:content-['']",
        className,
      )}
    >
      {t("key.getYour", { name })}
      <ExternalLink className="h-3 w-3" aria-hidden />
      <span className="sr-only">{t("key.opensNewTab")}</span>
    </a>
  );
}
