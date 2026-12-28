import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";

const PILL = "h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold";

/** A search that found nothing on its tab: clear it, or make the missing thing yourself. */
export function NothingMatches({
  body,
  onClear,
  action,
}: {
  body: string;
  onClear: () => void;
  action: { label: string; onClick: () => void };
}) {
  const { t } = useTranslation("plugins");
  return (
    <div className="rounded-[1.4rem] border border-dashed border-border/70 px-6 py-14 text-center">
      <p className="text-sm font-semibold text-foreground">{t("browse.nothingTitle")}</p>
      <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted-foreground">{body}</p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <Button type="button" variant="outline" onClick={onClear} className={PILL}>
          {t("search.clear")}
        </Button>
        <Button type="button" variant="outline" onClick={action.onClick} className={PILL}>
          <Plus aria-hidden />
          {action.label}
        </Button>
      </div>
    </div>
  );
}
