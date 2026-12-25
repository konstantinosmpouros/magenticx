import type { ReactNode } from "react";
import { ChevronRight, Loader2, UserRound, UserRoundPlus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";
import { IdpTile } from "@/shared/ui/idp-logo";
import { cn } from "@/shared/lib/utils";
import type { AccountChoice } from "@/shared/lib/types";

/**
 * "Which account?", over the sign-in page: an account is already open at the
 * provider (the Oracle Cloud console shares our app's sign-in), and nobody enters
 * with it without saying so. The other row signs out there first, because Oracle
 * refuses another person's password while a session is open.
 */
type AccountChoiceDialogProps = {
  choice: AccountChoice;
  /** The answer the browser is already leaving with. */
  answered: "current" | "other" | "cancel" | null;
  onAnswer: (account: "current" | "other" | "cancel") => void;
};

function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
}

function Row({
  avatar,
  avatarClassName,
  busy,
  disabled,
  onClick,
  children,
}: {
  avatar: ReactNode;
  avatarClassName: string;
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-busy={busy}
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-3.5 rounded-2xl border border-border/70 px-3.5 py-3 text-left transition-[background-color,opacity] hover:bg-[hsl(var(--hover-surface))] focus-ring disabled:cursor-default",
        disabled && !busy && "opacity-50",
      )}
    >
      <span
        aria-hidden="true"
        className={cn("grid size-10 shrink-0 place-items-center rounded-full text-sm font-semibold", avatarClassName)}
      >
        {avatar}
      </span>
      <span className="min-w-0 flex-1">{children}</span>
      {busy ? (
        <Loader2 aria-hidden="true" className="size-4 shrink-0 animate-spin text-muted-foreground" />
      ) : (
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      )}
    </button>
  );
}

export function AccountChoiceDialog({ choice, answered, onAnswer }: AccountChoiceDialogProps) {
  const { t } = useTranslation("auth");
  const { label } = choice;
  // Without a name the email stands in for it; without either, nobody is named.
  const title = choice.name ?? choice.email;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onAnswer("cancel"))}>
      <DialogContent
        className="max-w-[25rem] gap-0 border-border/70 bg-card p-0 outline-none"
        // Neither account is the default: focus the panel, not the first row.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
      >
        <div className="flex min-w-0 flex-col items-center px-6 pb-5 pt-7 text-center">
          <IdpTile brand={choice.brand} className="size-11 rounded-2xl [&_svg]:size-6" />
          <DialogTitle className="mt-4 text-balance text-[1.1875rem] leading-snug">
            {t("login.accountChoice.title", { label })}
          </DialogTitle>
          <DialogDescription className="mt-1.5 text-balance text-[13px] leading-snug">
            {t("login.accountChoice.body", { label })}
          </DialogDescription>
        </div>
        <div className="min-w-0 space-y-2.5 px-4 pb-5 sm:px-5">
          <Row
            avatar={title ? initialsOf(title) : <UserRound className="size-[18px]" />}
            avatarClassName="bg-primary/15 text-primary"
            busy={answered === "current"}
            disabled={answered !== null}
            onClick={() => onAnswer("current")}
          >
            <span className={cn("block text-sm font-semibold text-foreground", title ? "truncate" : "leading-snug")}>
              {title ?? t("login.accountChoice.current")}
            </span>
            {choice.name && choice.email ? (
              <span className="block truncate text-[13px] text-muted-foreground">{choice.email}</span>
            ) : null}
            <span className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
              {t("login.accountChoice.open")}
            </span>
          </Row>
          <Row
            avatar={<UserRoundPlus className="size-[18px]" />}
            avatarClassName="bg-muted text-foreground"
            busy={answered === "other"}
            disabled={answered !== null}
            onClick={() => onAnswer("other")}
          >
            <span className="block text-sm font-semibold text-foreground">{t("login.accountChoice.other")}</span>
            <span className="block text-[13px] leading-snug text-muted-foreground">
              {t("login.accountChoice.otherBody", { label })}
            </span>
          </Row>
        </div>
      </DialogContent>
    </Dialog>
  );
}
