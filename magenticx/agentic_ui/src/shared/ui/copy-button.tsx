/**
 * Copy text to the clipboard, with a brief "Copied" for the eye and screen
 * readers. Promoted from the agent builder once the Plugins page's `mcp.json`
 * view needed it too; each page passes its own button look in `className`.
 */
import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";

export function CopyButton({
  text,
  label,
  disabled,
  className,
}: {
  text: string;
  label?: string;
  disabled?: boolean;
  className?: string;
}) {
  const { t } = useTranslation("common");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className={cn(className)}
      disabled={disabled}
      onClick={() => {
        void navigator.clipboard
          ?.writeText(text)
          .then(() => setCopied(true))
          .catch(() => setCopied(false));
      }}
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-primary" aria-hidden />
      ) : (
        <Copy className="h-3.5 w-3.5" aria-hidden />
      )}
      <span aria-live="polite">{copied ? t("copy.copied") : (label ?? t("actions.copy"))}</span>
    </button>
  );
}
