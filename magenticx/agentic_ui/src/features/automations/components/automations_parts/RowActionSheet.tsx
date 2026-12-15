/**
 * The Automations page's phone action sheet (plan 50 R1: "every panel is a
 * bottom sheet with a drag handle"): a row's ⋯ on a phone opens its actions
 * here — the row's name, then one line per action, a destructive one last
 * after a hairline. Built on the panel pattern's `BottomSheet` (drag or flick
 * down, Esc or the scrim to close).
 *
 * The provider renders the sheet once for the page, so the sheet covers the
 * page's box rather than the row it came from. An action runs after the sheet
 * started handing focus back (next task), so a dialog it opens (Delete's confirm) keeps
 * that dialog's focus.
 */
import * as React from "react";
import { useTranslation } from "react-i18next";

import type { AutomationRowAction, AutomationRowActionSheet } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { BottomSheet } from "@/shared/ui/panel";
import { RowActionSheetContext } from "@/features/automations/hooks/useRowActionSheet";

export function RowActionSheetProvider({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation("automations");
  const [sheet, setSheet] = React.useState<AutomationRowActionSheet | null>(null);
  const [open, setOpen] = React.useState(false);
  const openSheet = React.useCallback((next: AutomationRowActionSheet) => {
    setSheet(next);
    setOpen(true);
  }, []);

  const choose = (action: AutomationRowAction) => {
    setOpen(false);
    window.setTimeout(() => action.onSelect(), 0);
  };
  const plain = sheet?.actions.filter((action) => !action.danger) ?? [];
  const danger = sheet?.actions.filter((action) => action.danger) ?? [];
  const row = (action: AutomationRowAction) => {
    const Icon = action.icon;
    return (
      <button
        key={action.id}
        type="button"
        disabled={action.disabled}
        onClick={() => choose(action)}
        className={cn(
          "flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm transition-colors focus-ring active:bg-[hsl(var(--hover-surface))] disabled:pointer-events-none disabled:opacity-50",
          action.danger ? "text-destructive" : "text-foreground",
        )}
      >
        <Icon className="h-[18px] w-[18px] flex-shrink-0 opacity-80" aria-hidden />
        {action.label}
      </button>
    );
  };

  return (
    <RowActionSheetContext.Provider value={openSheet}>
      {children}
      <BottomSheet
        open={open}
        onClose={() => setOpen(false)}
        label={sheet ? t("row.sheetLabel", { title: sheet.title }) : t("row.sheetFallback")}
      >
        {sheet ? (
          <div
            className="px-3 pb-[max(1rem,env(safe-area-inset-bottom))]"
            data-testid="row-action-sheet"
          >
            <p className="truncate px-3 pb-2 pt-1 text-[15px] font-semibold text-foreground">
              {sheet.title}
            </p>
            <div className="flex flex-col">{plain.map(row)}</div>
            {plain.length && danger.length ? (
              <div className="mx-3 my-1.5 border-t border-border/60" />
            ) : null}
            <div className="flex flex-col">{danger.map(row)}</div>
          </div>
        ) : null}
      </BottomSheet>
    </RowActionSheetContext.Provider>
  );
}
