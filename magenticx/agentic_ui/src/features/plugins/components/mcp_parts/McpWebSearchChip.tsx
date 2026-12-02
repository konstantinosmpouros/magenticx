import { Globe } from "lucide-react";

import { cn } from "@/shared/lib/utils";

/**
 * "Web search": the server searches the web, so its results get source
 * citations in answers (only web search servers' results ever do). Read-only:
 * a catalogue entry's flag is set by the platform (Tavily is one), a custom
 * server's by the user in its form. The same quiet pill as McpHealthChip, in
 * the neutral tone — it describes the server, it is not a state to act on.
 *
 * `iconOnlyOnPhone` keeps a dense row from losing its name to two chips: below
 * `sm` the words stay for screen readers only and the globe stands alone.
 */
export function McpWebSearchChip({
  iconOnlyOnPhone = false,
  className,
}: {
  iconOnlyOnPhone?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-muted px-2 py-0.5 text-[11.5px] font-medium leading-4 text-muted-foreground",
        className,
      )}
    >
      <Globe className="h-3 w-3" aria-hidden />
      <span className={iconOnlyOnPhone ? "sr-only sm:not-sr-only" : undefined}>Web search</span>
    </span>
  );
}
