/**
 * A save refused because someone saved first (plan 44, Phase 4.2): the
 * agent's run or another tab wrote version n while the user was editing an
 * older one. Never last-write-wins — the user picks:
 *
 * - **Keep theirs:** the newer version replaces the editor's text;
 * - **Keep mine:** the user's text is saved again, on top of version n;
 * - **Compare:** both, as a diff, with the same two choices above it.
 *
 * Closing the dialog decides nothing: the header keeps a "Resolve" button.
 */
import { GitCompareArrows } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";

export function CanvasConflictDialog({
  open,
  version,
  byAgent,
  onOpenChange,
  onCompare,
  onKeepTheirs,
  onKeepMine,
}: {
  open: boolean;
  /** The newer version's number. */
  version: number;
  /** Whether the agent wrote it (else another tab of yours, or unknown). */
  byAgent: boolean | null;
  onOpenChange: (open: boolean) => void;
  onCompare: () => void;
  onKeepTheirs: () => void;
  onKeepMine: () => void;
}) {
  const { t } = useTranslation("canvas");
  const body =
    byAgent === true
      ? t("conflict.bodyAgent", { version })
      : byAgent === false
        ? t("conflict.bodyYou", { version })
        : t("conflict.bodySomeone", { version });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader className="text-left">
          <span className="mb-1 flex h-9 w-9 items-center justify-center rounded-xl bg-warning/15 text-warning">
            <GitCompareArrows className="size-[18px]" aria-hidden="true" />
          </span>
          <DialogTitle className="text-base">
            {t("conflict.title")}
          </DialogTitle>
          <DialogDescription className="text-sm leading-relaxed">
            {body}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:justify-between sm:space-x-0">
          <Button variant="ghost" className="gap-1.5 rounded-full sm:mr-auto" onClick={onCompare}>
            <GitCompareArrows className="size-4" aria-hidden="true" />
            {t("conflict.compare")}
          </Button>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button variant="outline" className="rounded-full" onClick={onKeepTheirs}>
              {t("conflict.keepTheirs")}
            </Button>
            <Button className="rounded-full" onClick={onKeepMine}>
              {t("conflict.keepMine")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
