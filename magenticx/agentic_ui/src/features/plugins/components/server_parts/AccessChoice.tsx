import { useId } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import type { ConnectorAccess } from "@/shared/lib/types";
import { accessLabel } from "@/features/plugins/lib/connectorAccess";

/**
 * "Read only" or "Read & write" (plan 53): the same two cards when a connector
 * is connected and, afterwards, on its page. Real radio buttons, so the arrow
 * keys and a screen reader work with no code of ours.
 */
export function AccessChoice({
  levels,
  value,
  onChange,
  disabled,
}: {
  levels: readonly ConnectorAccess[];
  value: ConnectorAccess | null;
  onChange: (access: ConnectorAccess) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation("plugins");
  const name = useId();
  return (
    <fieldset disabled={disabled} className="disabled:opacity-60">
      <legend className="mb-2 text-[13px] font-medium text-foreground">{t("connect.accessTitle")}</legend>
      <div className="grid grid-cols-2 gap-2">
        {levels.map((level) => (
          <label
            key={level}
            className={cn(
              "flex items-start gap-2.5 rounded-2xl p-3 ring-1 ring-inset transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
              !disabled && "cursor-pointer",
              value === level ? "bg-primary/5 ring-primary/60" : "ring-border/70 hover:bg-[hsl(var(--hover-surface))]",
            )}
          >
            <input
              type="radio"
              name={name}
              value={level}
              checked={value === level}
              onChange={() => onChange(level)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[hsl(var(--primary))] focus:outline-none"
            />
            <span className="min-w-0">
              <span className="block text-[13px] font-medium text-foreground">{accessLabel(level)}</span>
              <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{t(`connect.accessText.${level}`)}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
