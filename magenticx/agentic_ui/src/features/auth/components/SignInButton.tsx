import { KeyRound, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { MicrosoftLogo } from "@/shared/ui/microsoft-logo";
import { cn } from "@/shared/lib/utils";
import type { SignInOption } from "@/features/auth/lib/signInOptions";

// Shared by every face: size, type and the lift and press. The lift and press
// are CSS on the button itself — a framer-motion tap wrapper would be a tab
// stop of its own.
const BASE =
  "h-12 w-full gap-3 rounded-xl text-[15px] font-semibold transition-[background-color,box-shadow,transform] duration-200 ease-out hover:-translate-y-px active:translate-y-0 active:scale-[0.985] motion-reduce:transform-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-wait disabled:opacity-90";

// Microsoft's own sign-in button themes (their branding guidelines define the
// approved styles, so this is not the app accent): the light face on the night
// glass, the dark face on a light card — whichever stands out.
const MICROSOFT_FACE =
  "bg-[#2f2f2f] text-white shadow-[0_14px_32px_-18px_rgba(0,0,0,0.6)] hover:bg-[#1f1f1f] dark:bg-white dark:text-[#2f2f2f] dark:shadow-[inset_0_-1px_0_rgba(0,0,0,0.08),0_16px_40px_-18px_rgba(255,255,255,0.45)] dark:hover:bg-neutral-100";

// Any other identity provider: a neutral face in the theme's own tokens, so no
// provider is dressed up as another's brand.
const NEUTRAL_FACE =
  "border border-border bg-secondary text-secondary-foreground shadow-[0_14px_32px_-20px_hsl(var(--foreground)/0.35)] hover:bg-[hsl(var(--hover-surface-strong))]";

/**
 * One sign-in button: Microsoft's for an Entra provider, a neutral one (key
 * icon, "Sign in with {{label}}") for any OpenID Connect IdP. `busy` is the
 * button the browser is being handed off from; `disabled` holds the others.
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

  return (
    <Button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-busy={busy}
      className={cn(BASE, microsoft ? MICROSOFT_FACE : NEUTRAL_FACE)}
    >
      {busy ? (
        <Loader2 className="!h-[18px] !w-[18px] animate-spin" aria-hidden="true" />
      ) : microsoft ? (
        <MicrosoftLogo className="!h-[18px] !w-[18px]" />
      ) : (
        <KeyRound className="!h-[18px] !w-[18px]" aria-hidden="true" />
      )}
      <span className="truncate">{label}</span>
    </Button>
  );
}
