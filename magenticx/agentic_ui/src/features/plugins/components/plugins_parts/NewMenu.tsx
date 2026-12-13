import { Plus, Sparkles } from "lucide-react";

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
 * The Plugins page's one "+ New" (plan 51): a dense menu of single-line rows
 * with the app's own marks — the MCP logo for an MCP server added by its URL,
 * Sparkles (as on an agent's Skills tab) for a skill of your own. On a phone
 * the button is a square `+`.
 */
export function NewMenu({ onNewServer, onNewSkill }: { onNewServer: () => void; onNewSkill: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          aria-label="New"
          data-tour="plugins-new"
          className="h-9 shrink-0 gap-1.5 rounded-full px-4 text-[13.5px] font-semibold transition-[background-color,transform] active:scale-[0.97] max-sm:h-11 max-sm:w-11 max-sm:rounded-xl max-sm:px-0"
        >
          <Plus aria-hidden />
          <span className="max-sm:sr-only">New</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="w-44 rounded-xl p-1">
        <DropdownMenuItem className={ITEM} onSelect={onNewServer}>
          <McpIcon className="h-4 w-4 text-muted-foreground" aria-hidden />
          MCP server
        </DropdownMenuItem>
        <DropdownMenuItem className={ITEM} onSelect={onNewSkill}>
          <Sparkles className="h-4 w-4 text-muted-foreground" aria-hidden />
          Skill
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
