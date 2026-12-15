import { Workflow } from "lucide-react";
import { useTranslation } from "react-i18next";

/** "Build it with the agent"'s picture: a "/workflow …" message and the builder's reply with a draft. */
export function BuilderChatArt() {
  const { t } = useTranslation("workflows");
  return (
    <div className="flex w-60 flex-col gap-2">
      <div className="self-end rounded-2xl rounded-br-md bg-primary/[0.14] px-3 py-1.5 text-[11px] font-medium text-foreground">
        {/* eslint-disable-next-line no-restricted-syntax -- the slash command, typed as is */}
        <span className="text-primary">/workflow</span> {t("start.artPrompt")}
      </div>
      <div className="flex items-start gap-1.5">
        <span className="mt-0.5 h-4 w-4 shrink-0 rounded-full bg-primary/30" />
        <div className="flex flex-1 flex-col gap-1.5 rounded-2xl rounded-tl-md border border-border/80 bg-card px-2.5 py-2 shadow-[0_6px_16px_-10px_hsl(var(--foreground)/0.35)]">
          <span className="h-1.5 w-24 rounded-full bg-foreground/20" />
          <div className="flex items-center gap-1.5 rounded-lg border border-primary/40 px-1.5 py-1">
            <span className="flex h-3.5 w-3.5 items-center justify-center rounded-md bg-primary/25 text-primary">
              <Workflow className="h-2.5 w-2.5" />
            </span>
            <span className="h-1.5 w-16 rounded-full bg-foreground/25" />
            <span className="ml-auto h-1.5 w-6 rounded-full bg-primary/50" />
          </div>
        </div>
      </div>
    </div>
  );
}
