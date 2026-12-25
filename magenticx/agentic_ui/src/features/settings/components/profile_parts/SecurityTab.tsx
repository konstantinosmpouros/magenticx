import { useState, type ReactNode } from "react";
import { LogOut } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { revokeAllSessions } from "@/shared/lib/api";
import { toastError } from "@/shared/lib/toast";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { useToast } from "@/shared/hooks/use-toast";

import { DangerButton, InfoCard, SoftPanel } from "@/shared/ui/surfaces";
import { DevicesCard } from "./DevicesCard";
import { SignInMethodsCard } from "./SignInMethodsCard";

/**
 * SecurityTab — how the person stays signed in and how to sign out, kept
 * minimal like the other tabs: one Session card with the sign-in and its
 * lifetime (silent refresh keeps a session up to 20 days, 12 idle days sign
 * you out), Log out on this device (a calm button: nothing is lost), and Log
 * out everywhere (red, behind a confirmation). Below it, Your devices: where the
 * account is signed in, and signing one of them out. Then Sign-in methods: the
 * providers this one account can sign in with, and linking another (shown only
 * where there is something to link or remove).
 */
type SecurityTabProps = {
  onLogout: () => void;
  /** The signed-in user, whose devices and sign-in methods the other cards list. */
  userId: string | null;
  /** When this session signed in (the account's last sign-in). */
  signedInAt?: Date | string | null;
};

export default function SecurityTab({ onLogout, userId, signedInAt = null }: SecurityTabProps) {
  const { t } = useTranslation("settings");
  const format = useFormatters();
  const { toast } = useToast();
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Revoking ends THIS session too, so there is no success state to render —
  // the only correct next screen is the login page. Rethrowing on failure keeps
  // `ConfirmDialog` open so the user can retry instead of losing the dialog and
  // being left unsure whether anything happened.
  const handleRevokeAll = async () => {
    try {
      await revokeAllSessions();
    } catch (error) {
      toastError(toast, t("security.failedTitle"), error, {
        description: t("security.failedBody"),
      });
      throw error;
    }
    onLogout();
  };

  const row = (title: string, hint: string, control: ReactNode) => (
    <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <span className="min-w-0">
        <span className="block text-[13.5px] font-medium text-foreground">{title}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>
      </span>
      {control}
    </div>
  );

  return (
    <div className="space-y-8">
      <InfoCard title={t("security.session")}>
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          {row(
            t("security.signedIn"),
            t("security.signedInHint"),
            signedInAt ? (
              <span className="shrink-0 text-[12.5px] text-foreground/70">
                {t("security.since", { date: format.dateTime(signedInAt) })}
              </span>
            ) : null,
          )}
          {row(
            t("security.logOutHere"),
            t("security.logOutHereHint"),
            <button
              type="button"
              onClick={onLogout}
              className="relative inline-flex shrink-0 items-center gap-1.5 self-start rounded-full bg-muted px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-[hsl(var(--hover-surface-strong))] focus-ring sm:self-auto after:absolute after:-inset-1.5 after:content-['']"
            >
              <LogOut className="size-3.5" aria-hidden />
              {t("security.logOut")}
            </button>,
          )}
          {row(
            t("security.logOutAll"),
            t("security.logOutAllHint"),
            <DangerButton size="sm" onClick={() => setConfirmOpen(true)} className="shrink-0 self-start sm:self-auto">
              <LogOut className="size-3.5" aria-hidden />
              {t("security.logOutEverywhere")}
            </DangerButton>,
          )}
        </SoftPanel>
      </InfoCard>

      <DevicesCard userId={userId} />

      <SignInMethodsCard userId={userId} />

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t("security.confirmTitle")}
        description={t("security.confirmBody")}
        confirmLabel={t("security.logOutEverywhere")}
        onConfirm={handleRevokeAll}
      />
    </div>
  );
}
