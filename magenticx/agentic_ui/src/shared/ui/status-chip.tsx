import type { LucideIcon } from "lucide-react";
import { AlertTriangle, CheckCircle2, Circle, CircleDashed, Power } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { ProviderLogo } from "@/shared/ui/provider-logo";

/**
 * A small state pill: an icon and a word or two ("Active", "Key rejected",
 * "Needs OpenAI · off"). The same quiet pill as the Plugins page's MCP health
 * chip (McpHealthChip), shared because Settings, the agents pages and the
 * workflow builder show provider states too. Built here because shadcn's
 * Badge has no icon slot, and state must never be told by colour alone:
 * every tone has its own icon — or, for a chip about one provider, that
 * provider's mark beside the words that say what is wrong.
 */
export type StatusChipTone = "muted" | "neutral" | "positive" | "warning" | "destructive";

const TONES: Record<StatusChipTone, { className: string; icon: LucideIcon }> = {
  muted: { className: "bg-muted text-muted-foreground", icon: CircleDashed },
  neutral: { className: "bg-primary/10 text-primary", icon: Circle },
  positive: { className: "bg-success/10 text-success", icon: CheckCircle2 },
  warning: { className: "bg-warning/10 text-warning", icon: Power },
  destructive: { className: "bg-destructive/10 text-destructive", icon: AlertTriangle },
};

export function StatusChip({
  tone,
  label,
  icon,
  providerId,
  className,
}: {
  tone: StatusChipTone;
  label: string;
  /** Overrides the tone's own icon (an "off" provider wears Power in a muted tone). */
  icon?: LucideIcon;
  /** A chip about one provider leads with its mark instead of an icon. */
  providerId?: string | null;
  className?: string;
}) {
  const Icon = icon ?? TONES[tone].icon;
  return (
    <span
      className={cn(
        "inline-flex max-w-full shrink-0 items-center gap-1 whitespace-nowrap rounded-full py-0.5 text-[11.5px] font-medium leading-4",
        providerId ? "pl-0.5 pr-2" : "px-2",
        TONES[tone].className,
        className,
      )}
    >
      {providerId ? (
        <ProviderLogo providerId={providerId} size="xs" className="rounded-full" />
      ) : (
        <Icon className="h-3 w-3 shrink-0" aria-hidden />
      )}
      <span className="truncate">{label}</span>
    </span>
  );
}
