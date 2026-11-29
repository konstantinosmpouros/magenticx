import { Hourglass } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";

/**
 * What "New MCP server" opens on the Plugins page while adding your own server
 * is not built: the MCP gateway serves a fixed catalogue today, so the button
 * says plainly that this is coming instead of leading to a form that can't
 * work. Built on the shared shadcn Dialog; replace it with the real form when
 * plug-and-play servers land.
 */
export function NewMcpServerDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm border border-border/70 bg-background p-6 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-muted/60 text-primary">
          <Hourglass className="h-5 w-5" aria-hidden />
        </div>
        <DialogTitle className="mt-4 text-lg font-semibold text-foreground">
          Coming soon
        </DialogTitle>
        <DialogDescription className="mt-1 text-sm text-muted-foreground">
          Adding your own MCP server isn&apos;t available yet.
        </DialogDescription>
        <Button
          type="button"
          onClick={() => onOpenChange(false)}
          className="mt-5 h-10 w-full rounded-full font-semibold [@media(pointer:coarse)]:min-h-11"
        >
          OK
        </Button>
      </DialogContent>
    </Dialog>
  );
}
