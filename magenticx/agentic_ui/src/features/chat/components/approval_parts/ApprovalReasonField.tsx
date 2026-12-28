import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import { Textarea } from "@/shared/ui/textarea";

type ApprovalReasonFieldProps = {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
};

/**
 * Why a call is denied, for the agent to read: optional, in view beside the
 * decision and never a step of its own, so Deny stays one click. It only holds
 * text: no key in it allows, denies or sends anything (Enter is a newline).
 */
export function ApprovalReasonField({ value, onChange, disabled, className }: ApprovalReasonFieldProps) {
  const { t } = useTranslation("chat");
  return (
    <Textarea
      rows={1}
      value={value}
      maxLength={2000}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      placeholder={t("approval.reasonPlaceholder")}
      aria-label={t("approval.reasonPlaceholder")}
      className={cn(
        "max-h-32 min-h-9 w-full min-w-0 resize-none rounded-[1.1rem] border-border bg-background px-3.5 py-[7px] text-[13px] leading-[1.45] [field-sizing:content] placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-offset-0",
        className,
      )}
    />
  );
}
