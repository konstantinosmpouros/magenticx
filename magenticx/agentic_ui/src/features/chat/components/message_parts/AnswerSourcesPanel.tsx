import { useTranslation } from "react-i18next";
import { BookOpen, CircleHelp } from "lucide-react";

import type { AnswerSources } from "@/features/chat/lib/answerSources";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/shared/ui/sheet";
import { SourcesList } from "./SourcesList";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";

// The Sources panel of one answer (plan 42), opened from the answer's "More"
// menu: built like the Plan and Sub-agents panels (RunSidePanels) on the same
// Sheet. First the sources the answer's text points at, with no heading; then
// a "More" section, always titled, with the other pages its runs found — the
// first few shown and a long tail behind "N more" (the list is `SourcesList`,
// shared with Deep research's Sources tab). Which source falls where:
// lib/answerSources.

type AnswerSourcesPanelProps = {
  sources: AnswerSources;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function AnswerSourcesPanel({ sources, open, onOpenChange }: AnswerSourcesPanelProps) {
  const { t } = useTranslation("chat");
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-md"
        // Focus the panel itself, not its first button: the help button's
        // tooltip opens on focus and showed up on its own whenever the panel opened.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus();
        }}
      >
        <SheetHeader className="border-b border-border/70 px-5 py-4 text-left">
          {/* pr-8 keeps the title clear of the sheet's own close button. */}
          <div className="flex items-center gap-1.5 pr-8">
            <SheetTitle className="flex items-center gap-2.5 text-base">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-border bg-secondary/55 text-primary">
                <BookOpen className="h-4 w-4" aria-hidden="true" />
              </span>
              {t("sources.title")}
            </SheetTitle>
            <TooltipProvider>
              <Tooltip delayDuration={150}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={t("sources.about")}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground focus-ring [@media(hover:none)]:h-11 [@media(hover:none)]:w-11"
                  >
                    <CircleHelp className="h-4 w-4" aria-hidden="true" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="text-xs">
                  {t("sources.description")}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
          <SheetDescription className="sr-only">{t("sources.description")}</SheetDescription>
        </SheetHeader>
        <div className="scrollbar-muted min-h-0 flex-1 overflow-y-auto px-3 py-3">
          <SourcesList sources={sources} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
