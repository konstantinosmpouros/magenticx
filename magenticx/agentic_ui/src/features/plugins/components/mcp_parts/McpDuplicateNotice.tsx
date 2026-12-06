import { CopyCheck, Loader2, Replace } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";
import type { McpCatalogueEntry, McpDuplicate } from "@/shared/lib/types";
import { PILL_BUTTON, TOUCH_HIT } from "@/features/plugins/lib/styles";
import { McpServerTile } from "@/shared/ui/McpServerTile";

/**
 * "You already have this server" in the add dialog: the bridge refused the
 * add (`409 mcp_server_duplicate`) because one of the user's servers lives at
 * the same address, so every agent would get its tools twice.
 *
 * When the server there was added by URL and the address is a catalogue
 * entry's, it offers "Replace with the catalogue version": the bridge adds the
 * entry and removes the server added by URL in one step, moving its key, trust
 * and tool choices. Otherwise it only explains (the header's back arrow
 * returns to the catalogue).
 *
 * Built from the page's own banner chrome (the tool-change banner's card, the
 * pill buttons): no shadcn Alert is installed, and the dialog's other steps
 * use this shape.
 */
export function McpDuplicateNotice({
  duplicate,
  entry,
  busy,
  onReplace,
  onCancel,
  className,
}: {
  duplicate: McpDuplicate;
  /** The catalogue entry that can replace the server added by URL; null when none can. */
  entry: McpCatalogueEntry | null;
  busy: boolean;
  onReplace: () => void;
  /** Close the dialog (the header's back arrow returns to the catalogue). */
  onCancel: () => void;
  className?: string;
}) {
  const byUrl = duplicate.existingKind === "remote";
  const canReplace = byUrl && entry !== null;
  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", className)}>
      <div className="px-5 pb-4 pt-1">
        <section
          role="alert"
          aria-label="Server already added"
          className="rounded-2xl border border-warning/40 bg-warning/5 px-4 py-3.5"
        >
          <div className="flex items-start gap-3">
            {entry ? (
              <McpServerTile host={entry.logoHost} name={entry.name} size="lg" />
            ) : (
              <CopyCheck className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
            )}
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold text-foreground">
                You already have {duplicate.name}
                {byUrl ? <span className="font-normal text-muted-foreground"> (added by URL)</span> : null}
              </h3>
              <p className="mt-1 text-[13px] leading-snug text-muted-foreground">
                It's the same server, so adding it again would give every agent each of its tools twice.
              </p>
              {canReplace ? (
                <p className="mt-2 text-[13px] leading-snug text-muted-foreground">
                  The catalogue version takes over its key (when it can be moved), Trusted and the
                  tools you switched on. The server added by URL is removed.
                </p>
              ) : null}
            </div>
          </div>
        </section>
      </div>
      <div className="mt-auto flex flex-wrap items-center justify-end gap-2 border-t border-border/70 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 sm:pb-4">
        <Button type="button" variant="ghost" onClick={onCancel} className={cn(PILL_BUTTON, TOUCH_HIT, "font-medium")}>
          Cancel
        </Button>
        {canReplace ? (
          <Button
            type="button"
            onClick={onReplace}
            disabled={busy}
            aria-busy={busy || undefined}
            className={cn(PILL_BUTTON, TOUCH_HIT)}
          >
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Replace aria-hidden />}
            Replace with the catalogue version
          </Button>
        ) : null}
      </div>
    </div>
  );
}
