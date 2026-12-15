import { ChevronDown, Plus, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { McpIcon } from "@/shared/ui/mcp-icon";

const ITEM = "min-h-9 gap-2.5 rounded-lg px-2 text-[13px] [@media(pointer:coarse)]:min-h-11";

/**
 * The Plugins header's "Add ▾" (plan 51): a dense menu of single-line rows
 * with the app's own marks — the MCP logo for an MCP server added by its URL,
 * Sparkles (as on an agent's Skills tab) for a new skill of your own. On a
 * phone the button is a round `+`.
 */
export function AddMenu({ onNewServer, onNewSkill }: { onNewServer: () => void; onNewSkill: () => void }) {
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
      <DropdownMenuContent align="end" sideOffset={6} className="w-48 rounded-xl p-1">
        <DropdownMenuItem className={ITEM} onSelect={onNewServer}>
          <McpIcon className="h-4 w-4 text-muted-foreground" aria-hidden />
          {t("add.serverByUrl")}
        </DropdownMenuItem>
        <DropdownMenuItem className={ITEM} onSelect={onNewSkill}>
          <Sparkles className="h-4 w-4 text-muted-foreground" aria-hidden />
          {t("add.newSkill")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
