import { Globe } from "lucide-react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

/**
 * "Web search" as a small muted globe after a server's name: the server
 * searches the web, so its results get source citations in answers (only web
 * search servers' results do). Read-only: the platform sets a catalogue
 * entry's flag, the user a custom server's. Hovering names it; the words are
 * always there for screen readers.
 */
export function McpWebSearchMark() {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex shrink-0 text-muted-foreground">
          <Globe className="size-3.5" aria-hidden />
          <span className="sr-only">Web search</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">Web search</TooltipContent>
    </Tooltip>
  );
}
