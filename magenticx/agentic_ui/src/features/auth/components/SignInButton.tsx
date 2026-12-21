import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { IdpMark } from "@/shared/ui/idp-logo";
import { cn } from "@/shared/lib/utils";
import type { SignInOption } from "@/features/auth/lib/signInOptions";

// Size, type and the lift and press. The lift and press are CSS on the button
// itself — a framer-motion tap wrapper would be a tab stop of its own.
const BASE =
  "h-12 w-full gap-3 rounded-xl text-[15px] font-medium transition-[background-color,box-shadow,transform] duration-200 ease-out hover:-translate-y-px active:translate-y-0 active:scale-[0.985] motion-reduce:transform-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-wait disabled:opacity-90";

// Every provider wears the face of Microsoft's own sign-in button (their
// branding guidelines define it, so these are not the app accent): light on the
// night glass, dark on a light card. One face keeps a page of several providers
// calm; only the mark tells them apart.
const FACE =
  "bg-[#2f2f2f] text-white shadow-[0_14px_32px_-18px_rgba(0,0,0,0.6)] hover:bg-[#1f1f1f] dark:bg-white dark:text-[#2f2f2f] dark:shadow-[inset_0_-1px_0_rgba(0,0,0,0.08),0_16px_40px_-18px_rgba(255,255,255,0.45)] dark:hover:bg-neutral-100";

/**
 * One sign-in button: the provider's mark and "Sign in with {{label}}"
 * (Microsoft's own wording for Entra), all in one face. `busy` is the button the
 * browser is being handed off from; `disabled` holds the others.
 */
export function SignInButton({
  option,
  busy,
  disabled,
  onClick,
}: {
  option: SignInOption;
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation("auth");
  const microsoft = option.kind === "entra";
  const named = option.label.trim().length > 0;

  let label: string;
  if (microsoft) {
    label = busy ? t("login.redirecting") : t("login.signIn");
  } else if (named) {
    label = busy ? t("login.redirectingTo", { label: option.label }) : t("login.signInWith", { label: option.label });
  } else {
    label = busy ? t("login.redirectingSso") : t("login.signInSso");
  }

  // Microsoft's squares only ever on an Entra provider.
  const brand = microsoft ? "microsoft" : option.brand === "microsoft" ? null : option.brand;
  return (
    <Button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-busy={busy}
      className={cn(BASE, FACE)}
    >
      {busy ? (
        <Loader2 className="!h-[18px] !w-[18px] animate-spin" aria-hidden="true" />
      ) : (
        <IdpMark brand={brand} className="!h-[18px] !w-[18px]" />
      )}
      <span className="truncate">{label}</span>
    </Button>
  );
}
