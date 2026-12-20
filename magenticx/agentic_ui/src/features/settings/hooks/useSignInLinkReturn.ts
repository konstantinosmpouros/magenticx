import { useEffect } from "react";
import { useLocation, useSearchParams } from "react-router-dom";

import { i18n } from "@/shared/lib/i18n";
import { toast } from "@/shared/hooks/use-toast";

// The return leg of linking a sign-in method (Settings → Security).
//
// Linking is a full-page trip through the other identity provider that lands
// back on `/?link=done` or `/?link=failed&reason=<why>`. This picks that up once
// the session is known, removes it from the URL so a reload does not replay it,
// reopens Settings on Security (where the list now shows the new method, or
// where to try again) and says how it went.

// The bridge's `reason` → its key under `security.methods.linkFailedReason`
// (catalogue keys are camelCase, the bridge's codes snake_case).
const FAILURE_KEYS = {
  denied: "denied",
  in_use: "inUse",
  already: "already",
  mismatch: "mismatch",
  failed: "failed",
} as const;
type FailureKey = (typeof FAILURE_KEYS)[keyof typeof FAILURE_KEYS];

/** The catalogue key for a failure `reason`; anything unknown is the generic one. */
export function linkFailureKey(raw: string | null): FailureKey {
  return raw !== null && Object.prototype.hasOwnProperty.call(FAILURE_KEYS, raw) ? FAILURE_KEYS[raw as keyof typeof FAILURE_KEYS] : "failed";
}

export function useSignInLinkReturn({
  enabled,
  openProfilePanel,
}: {
  enabled: boolean;
  openProfilePanel: (tab: string) => void;
}): void {
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const outcome = pathname === "/" ? params.get("link") : null;

  useEffect(() => {
    if (!enabled || (outcome !== "done" && outcome !== "failed")) return;
    const reason = linkFailureKey(params.get("reason"));
    const next = new URLSearchParams(params);
    next.delete("link");
    next.delete("reason");
    setParams(next, { replace: true });
    openProfilePanel("security");
    if (outcome === "done") {
      toast({ title: i18n.t("settings:security.methods.linkDone") });
    } else {
      toast({
        title: i18n.t("settings:security.methods.linkFailedTitle"),
        description: i18n.t(`settings:security.methods.linkFailedReason.${reason}`),
        variant: "destructive",
      });
    }
  }, [enabled, outcome, params, setParams, openProfilePanel]);
}
