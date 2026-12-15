import { ArrowLeft, SearchX } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import { SoftPanel } from "@/shared/ui/surfaces";
import { PRIMARY_BUTTON } from "@/features/agents/lib/styles";

/**
 * The chrome every Agents page shares — header, badge, the not-found state —
 * so the gallery, an agent's page and the builder read as one section, in the
 * same style as Automations beside them.
 */

/** Custom or Platform, the same pill on a card and on an agent's page. */
export function KindBadge({ custom, className }: { custom: boolean; className?: string }) {
  const { t } = useTranslation("agents");
  return (
    <span
      className={cn(
        "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium",
        custom ? "bg-primary/10 text-primary" : "bg-muted/60 text-muted-foreground",
        className,
      )}
    >
      {custom ? t("kind.custom") : t("kind.platform")}
    </span>
  );
}

/**
 * An agent id that is not in the user's catalog: unknown, deleted, or someone
 * else's. One answer for all three — telling them apart would confirm that
 * another user's agent exists.
 */
export function AgentNotFound({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation("agents");
  return (
    <div className="mx-auto w-full max-w-5xl px-4 pt-10 sm:px-6">
      <SoftPanel className="px-6 py-12 text-center">
        <span className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-muted/50 text-muted-foreground">
          <SearchX size={20} aria-hidden />
        </span>
        <h1 className="text-base font-semibold text-foreground">{t("notFound.title")}</h1>
        <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
          {t("notFound.body")}
        </p>
        <button type="button" onClick={onBack} className={cn(PRIMARY_BUTTON, "mt-5")}>
          <ArrowLeft className="h-4 w-4" aria-hidden /> {t("notFound.back")}
        </button>
      </SoftPanel>
    </div>
  );
}
