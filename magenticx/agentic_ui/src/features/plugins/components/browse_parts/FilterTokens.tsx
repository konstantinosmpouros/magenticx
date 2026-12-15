import { X } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { PluginsFilter } from "@/shared/lib/types";
import { NEED_OPTIONS } from "@/features/plugins/lib/browse";

/** What the Filter menu has on, as Linear-style tokens under the kind tabs ("Needs: Key ×"). */
export function FilterTokens({
  filter,
  onChange,
}: {
  filter: PluginsFilter;
  onChange: (filter: PluginsFilter) => void;
}) {
  const { t } = useTranslation("plugins");
  const items = [
    ...(filter.need !== "any"
      ? [
          {
            key: "need",
            name: t("filter.needs"),
            value: NEED_OPTIONS.some((option) => option.id === filter.need) ? t(`needs.${filter.need}.short`) : "",
            remove: () => onChange({ ...filter, need: "any" }),
          },
        ]
      : []),
    ...(filter.hideAdded
      ? [{ key: "hide", name: "", value: t("filter.hideAdded"), remove: () => onChange({ ...filter, hideAdded: false }) }]
      : []),
  ];
  if (!items.length) return null;
  return (
    <ul className="flex flex-wrap gap-1.5 pt-2.5" aria-label={t("filter.tokens")}>
      {items.map((item) => (
        <li
          key={item.key}
          className="inline-flex h-7 items-center overflow-hidden rounded-lg border border-border/70 bg-card text-xs"
        >
          {item.name ? (
            <span className="pl-2.5 pr-1 text-muted-foreground">{t("filter.tokenName", { name: item.name })}</span>
          ) : (
            <span className="pl-1.5" />
          )}
          <span className="pr-1.5 font-medium text-foreground">{item.value}</span>
          <button
            type="button"
            onClick={item.remove}
            aria-label={t("filter.removeToken", { name: item.name || item.value })}
            className="relative grid h-7 w-7 place-items-center border-l border-border/60 text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring after:absolute after:-inset-y-2 after:inset-x-0 after:content-['']"
          >
            <X className="h-3 w-3" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}
