import type * as React from "react";

import { BrandMark } from "@/shared/ui/brand-mark";

/**
 * A tab with nothing in it yet: what it is for, in a line. Its one action is
 * the header's New button right above — a second primary button here made two
 * competing calls to the same thing (the audit). The Schedules tab's template
 * grid renders right under it and is that state's main content. The defaults
 * are the Schedules tab's words; the Workflows tab passes its own.
 */
export function EmptyState({
  title = "No schedules yet",
  description = "Start blank with New schedule, or pick a template below.",
}: {
  title?: string;
  description?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-4 px-6 pb-8 pt-6 text-center">
      <BrandMark size={56} />
      <div className="max-w-sm space-y-1">
        <p className="text-base font-semibold text-foreground">{title}</p>
        <p className="text-sm leading-6 text-muted-foreground">{description}</p>
      </div>
    </div>
  );
}
