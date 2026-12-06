import { useState, type ReactNode } from "react";
import { LogOut } from "lucide-react";

import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { revokeAllSessions } from "@/shared/lib/api";
import { toastError } from "@/shared/lib/toast";
import { fmtDateTime } from "@/shared/lib/utils";
import { useToast } from "@/shared/hooks/use-toast";

import { DangerButton, InfoCard, SoftPanel } from "@/shared/ui/surfaces";

/**
 * SecurityTab — how the person stays signed in and how to sign out, kept
 * minimal like the other tabs: one Session card with the sign-in and its
 * lifetime (silent refresh keeps a session up to 20 days, 12 idle days sign
 * you out), Log out on this device (a calm button: nothing is lost), and Log
 * out everywhere (red, behind a confirmation).
 */
type SecurityTabProps = {
  onLogout: () => void;
  /** When this session signed in (the account's last sign-in). */
  signedInAt?: Date | string | null;
};

export default function SecurityTab({ onLogout, signedInAt = null }: SecurityTabProps) {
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
      toastError(toast, "Could not sign out everywhere", error, {
        description: "Your sessions were not changed. Please try again.",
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
      <InfoCard title="Session">
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          {row(
            "Signed in with Microsoft",
            "Stays signed in for up to 20 days · signs you out after 12 days without use",
            signedInAt ? (
              <span className="shrink-0 text-[12.5px] text-foreground/70">Since {fmtDateTime(signedInAt)}</span>
            ) : null,
          )}
          {row(
            "Log out of this device",
            "Ends this session and returns you to the sign-in screen",
            <button
              type="button"
              onClick={onLogout}
              className="relative inline-flex shrink-0 items-center gap-1.5 self-start rounded-full bg-muted px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-[hsl(var(--hover-surface-strong))] focus-ring sm:self-auto after:absolute after:-inset-1.5 after:content-['']"
            >
              <LogOut className="size-3.5" aria-hidden />
              Log out
            </button>,
          )}
          {row(
            "Log out of all devices",
            "Every browser and device, this one too. Use it if someone else may have access",
            <DangerButton size="sm" onClick={() => setConfirmOpen(true)} className="shrink-0 self-start sm:self-auto">
              <LogOut className="size-3.5" aria-hidden />
              Log out everywhere
            </DangerButton>,
          )}
        </SoftPanel>
      </InfoCard>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Log out of all devices?"
        description="Every browser and device signed in to this account will be signed out, including this one. You will need to sign in again."
        confirmLabel="Log out everywhere"
        onConfirm={handleRevokeAll}
      />
    </div>
  );
}
