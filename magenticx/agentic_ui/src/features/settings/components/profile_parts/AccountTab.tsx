import { useTranslation } from "react-i18next";

import { NA } from "@/shared/lib/consts";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { safeText } from "@/shared/lib/utils";
import type { UserPreferences, UserProfile } from "@/shared/lib/types";
import { SoftPanel } from "@/shared/ui/surfaces";
import { DeleteAccountCard } from "./DeleteAccountCard";

type AccountTabProps = {
  user: UserProfile | null;
  userPreferences: UserPreferences;
};

/**
 * AccountTab — who the person is signed in as, kept minimal like the other
 * tabs: the photo, name and email, a Profile card with only what is known
 * (empty fields are left out, never shown as "N/A"), and the danger zone
 * (Delete account) at the end, where account actions belong.
 */
export default function AccountTab({ user }: AccountTabProps) {
  const { t } = useTranslation("settings");
  const format = useFormatters();
  const known = (value: string | null | undefined) => {
    const text = safeText(value);
    return text === NA ? null : text;
  };
  const name = known(user?.displayName) ?? known(user?.fullName) ?? known(user?.username) ?? t("account.fallbackName");
  const email = known(user?.email);
  const initial = name.charAt(0).toUpperCase();

  const rows = [
    { label: t("account.name"), value: known(user?.fullName) ?? known(user?.displayName) },
    { label: t("account.email"), value: email },
    { label: t("account.memberSince"), value: user?.createdAt ? format.date(user.createdAt) : null },
    { label: t("account.lastSignIn"), value: user?.lastLoginAt ? format.dateTime(user.lastLoginAt) : null },
  ].filter((row): row is { label: string; value: string } => Boolean(row.value));

  return (
    <div className="min-w-0 max-w-full space-y-8 animate-fade-in">
      <div className="flex min-w-0 items-center gap-3.5">
        <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-[14px] bg-muted text-base font-semibold text-foreground">
          {user?.avatarUrl ? <img src={user.avatarUrl} alt="" className="size-full object-cover" /> : initial}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-base font-semibold text-foreground">{name}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {email ? t("account.emailAndProvider", { email }) : t("account.signedInWithMicrosoft")}
          </span>
        </span>
      </div>

      <section className="space-y-4">
        <h3 className="text-base font-semibold text-foreground">{t("account.profile")}</h3>
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          {rows.map((row) => (
            <div key={row.label} className="flex items-center justify-between gap-4 px-4 py-3">
              <span className="text-[13.5px] font-medium text-foreground">{row.label}</span>
              <span className="min-w-0 truncate text-right text-[13px] text-foreground/80">{row.value}</span>
            </div>
          ))}
        </SoftPanel>
      </section>

      <DeleteAccountCard userId={user?.id ?? null} />
    </div>
  );
}
