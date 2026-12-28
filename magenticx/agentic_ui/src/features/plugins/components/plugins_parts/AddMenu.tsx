import { Braces, ChevronDown, Plug, Plus, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";

const ITEM = "min-h-9 gap-2.5 rounded-lg px-2 text-[13px] [@media(pointer:coarse)]:min-h-11";
const ICON = "h-4 w-4 text-muted-foreground";

/**
 * The Plugins header's "Add ▾" (plans 51 and 58): a dense menu of single-line
 * rows — a connector of your own by its URL, a new skill, and the file that
 * holds all your connectors, for pasting one from another app. On a phone the
 * button is a round `+`.
 */
export function AddMenu({
  onNewConnector,
  onNewSkill,
  onEditJson,
}: {
  onNewConnector: () => void;
  onNewSkill: () => void;
  onEditJson: () => void;
}) {
  const { t } = useTranslation("plugins");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          aria-label={t("add.label")}
          data-tour="plugins-new"
          className="h-9 shrink-0 gap-1 rounded-full pl-3.5 pr-3 text-[13.5px] font-semibold transition-[background-color,transform] active:scale-[0.97] max-sm:size-11 max-sm:rounded-full max-sm:px-0"
        >
          <Plus className="sm:hidden" aria-hidden />
          <span className="max-sm:sr-only">{t("add.label")}</span>
          <ChevronDown className="opacity-80 max-sm:hidden" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="min-w-52 rounded-xl p-1">
        <DropdownMenuItem className={ITEM} onSelect={onNewConnector}>
          <Plug className={ICON} aria-hidden />
          {t("add.connectorByUrl")}
        </DropdownMenuItem>
        <DropdownMenuItem className={ITEM} onSelect={onNewSkill}>
          <Sparkles className={ICON} aria-hidden />
          {t("add.newSkill")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className={ITEM} onSelect={onEditJson}>
          <Braces className={ICON} aria-hidden />
          {t("add.editJson")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
