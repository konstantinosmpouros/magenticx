import { Plug } from "lucide-react";
import { useTranslation } from "react-i18next";

/** The Connectors tab until connectors ship: a quiet note of what is coming, on Browse and Installed. */
export function ConnectorsSoon() {
  const { t } = useTranslation("plugins");
  return (
    <div className="rounded-[1.4rem] border border-dashed border-border/70 px-6 py-14 text-center">
      <span className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-2xl bg-muted text-muted-foreground">
        <Plug className="h-[18px] w-[18px]" aria-hidden />
      </span>
      <p className="text-sm font-semibold text-foreground">{t("connectors.soonTitle")}</p>
      <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted-foreground">
        {t("connectors.soonBody")}
      </p>
    </div>
  );
}
