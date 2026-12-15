import { LifeBuoy } from "lucide-react";
import { useTranslation } from "react-i18next";

import { PRODUCT_NAME } from "@/shared/lib/consts";
import { ScrollArea } from "@/shared/ui/scroll-area";
import { PremiumModalShell } from "@/shared/ui/premium-modal-shell";
import HelpTab from "./profile_parts/HelpTab";

/**
 * HelpPanel — the dedicated Help modal, opened from the sidebar profile menu
 * (Help → Help center). Its own surface rather than a settings section: ways
 * to get help and the legal pages, not preferences. It grows with its short
 * content instead of holding a fixed height.
 */
type HelpPanelProps = {
  open: boolean;
  onClose: () => void;
  /** Leaves Help for the Keyboard shortcuts modal. */
  onOpenShortcuts: () => void;
};

export default function HelpPanel({ open, onClose, onOpenShortcuts }: HelpPanelProps) {
  const { t } = useTranslation("settings");
  return (
    <PremiumModalShell open={open} onClose={onClose} closeLabel={t("help.close")} className="max-w-xl">
      <div className="flex max-h-[85vh] flex-col">
        <div className="flex items-start gap-4 border-b border-white/10 px-6 py-5 pr-16 md:px-7">
          <div className="mt-1 hidden h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-white/[0.12] bg-white/[0.06] text-white/80 sm:flex">
            <LifeBuoy className="h-5 w-5" aria-hidden />
          </div>
          <div className="min-w-0">
            <h3 className="text-2xl font-semibold leading-tight tracking-tight text-white md:text-[2rem]">{t("help.title")}</h3>
            <p className="mt-1 text-sm text-white/55">{t("help.description", { product: PRODUCT_NAME })}</p>
          </div>
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <div className="px-6 py-6 md:px-7">
            <HelpTab onOpenShortcuts={onOpenShortcuts} />
          </div>
        </ScrollArea>
      </div>
    </PremiumModalShell>
  );
}
