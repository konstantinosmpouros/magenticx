import type * as React from "react";
import { useTranslation } from "react-i18next";

import { BrandMark } from "@/shared/ui/brand-mark";

/**
 * A tab with nothing in it yet: what it is for, in a line. Its one action is
 * the header's New button right above — a second primary button here made two
 * competing calls to the same thing (the audit). The Schedules tab's template
 * grid renders right under it and is that state's main content. The defaults
 * are the Schedules tab's words; the Workflows tab passes its own.
 */
export function EmptyState({
  title,
  description,
}: {
  title?: string;
  description?: React.ReactNode;
}) {
  const { t } = useTranslation("automations");
  return (
    <div className="flex flex-col items-center justify-center gap-4 px-6 pb-8 pt-6 text-center">
      <BrandMark size={56} />
      <div className="max-w-sm space-y-1">
        <p className="text-base font-semibold text-foreground">{title ?? t("empty.schedulesTitle")}</p>
        <p className="text-sm leading-6 text-muted-foreground">{description ?? t("empty.schedulesDescription")}</p>
      </div>
    </div>
  );
}
