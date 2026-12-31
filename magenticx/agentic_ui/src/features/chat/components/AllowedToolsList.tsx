import { useId } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";

import { ServerMark } from "@/features/chat/components/message_parts/tool_views/ServerMark";
import type { AllowedTools } from "@/features/chat/hooks/useAllowedTools";

/**
 * The tools that no longer ask in this chat, under the approval modes: each with
 * its connector's mark or its own icon, and a cross that makes it ask again. Five
 * rows show; past them only this list scrolls. Nothing at all while it is empty.
 */
export function AllowedToolsList({ tools, takeBack }: AllowedTools) {
  const { t } = useTranslation("chat");
  const headingId = useId();
  if (!tools.length) return null;
  return (
    <div className="mt-3 border-t border-border/60 pt-3">
      <p id={headingId} className="px-1 pb-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
        {t("runSettings.allowedInChat")}
      </p>
      {/* Five rows of 2.25rem. */}
      <ul aria-labelledby={headingId} className="max-h-[11.25rem] overflow-y-auto overscroll-contain">
        {tools.map(({ key, title, icon: Icon, server }) => (
          <li key={key} className="flex h-9 items-center gap-2.5 pl-1">
            {server ? (
              <ServerMark logo={server.logo} site={server.site} className="size-5" />
            ) : (
              <Icon aria-hidden className="mx-0.5 size-4 shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0 flex-1 truncate text-[13px] text-foreground" title={title}>
              {title}
            </span>
            <button
              type="button"
              onClick={() => takeBack(key)}
              aria-label={t("runSettings.takeBack", { tool: title })}
              className="focus-ring flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
            >
              <X aria-hidden className="size-3.5" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
