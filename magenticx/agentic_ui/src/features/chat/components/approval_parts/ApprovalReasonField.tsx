import { useTranslation } from "react-i18next";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Textarea } from "@/shared/ui/textarea";

type ApprovalReasonFieldProps = {
  value: string;
  onChange: (value: string) => void;
  /** Back: the denial is dropped and the card is as it was. */
  onCancel: () => void;
  onSend: () => void;
  busy?: boolean;
  /** "Deny" when it sends at once; "Done" for a row of several, sent later. */
  sendLabel?: string;
};

/**
 * Ctrl/Cmd+Enter sends. A plain Enter is left to the field (a newline): in a
 * reason field nothing approves, and nothing is sent by a key a person presses
 * while typing. Escape goes back, as Back does.
 */
const reasonKeyAction = (event: KeyboardEvent<HTMLTextAreaElement>): "send" | "back" | null => {
  if (event.nativeEvent.isComposing) return null;
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) return "send";
  if (event.key === "Escape") return "back";
  return null;
};

/**
 * Why a call is denied, optional, told to the agent: one line that grows as
 * the reason does, with Back and the send button beside it. It takes focus
 * when it opens, the caret after anything already typed.
 */
export function ApprovalReasonField({
  value,
  onChange,
  onCancel,
  onSend,
  busy = false,
  sendLabel,
}: ApprovalReasonFieldProps) {
  const { t } = useTranslation("chat");
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const field = ref.current;
    if (!field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, []);

  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-end justify-end gap-2 [@container(min-width:30rem)]:flex-nowrap">
      <Textarea
        ref={ref}
        rows={1}
        value={value}
        maxLength={2000}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          const action = reasonKeyAction(event);
          if (!action) return;
          event.preventDefault();
          if (busy) return;
          if (action === "send") onSend();
          else onCancel();
        }}
        placeholder={t("approval.reasonPlaceholder")}
        aria-label={t("approval.reasonPlaceholder")}
        aria-keyshortcuts="Control+Enter Meta+Enter Escape"
        className="max-h-32 min-h-9 min-w-0 basis-full resize-none rounded-[1.1rem] border-border bg-background px-3.5 py-[7px] text-[13px] leading-[1.45] [field-sizing:content] placeholder:text-muted-foreground/70 focus-visible:border-destructive/50 focus-visible:ring-2 focus-visible:ring-destructive/15 focus-visible:ring-offset-0 [@container(min-width:30rem)]:basis-auto [@container(min-width:30rem)]:flex-1"
      />
      <Button
        type="button"
        variant="ghost"
        onClick={onCancel}
        disabled={busy}
        className="h-9 shrink-0 rounded-full px-3 text-[13px] text-muted-foreground"
      >
        {t("approval.back")}
      </Button>
      <Button
        type="button"
        onClick={onSend}
        disabled={busy}
        className="h-9 shrink-0 gap-1.5 rounded-full bg-destructive px-4 text-[13px] font-semibold text-destructive-foreground hover:bg-destructive/90"
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
        {sendLabel ?? t("approval.deny")}
      </Button>
    </div>
  );
}
