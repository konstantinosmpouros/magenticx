import { useEffect, useId, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { AlertTriangle, Bug, CheckCircle2, ImagePlus, Loader2, Send, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { MAX_WORDS, PICTURE_TYPES, useProblemReport, type ProblemNotice } from "@/features/reporting/hooks/useProblemReport";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { PRODUCT_NAME } from "@/shared/lib/consts";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { PremiumModalShell } from "@/shared/ui/premium-modal-shell";
import { Textarea } from "@/shared/ui/textarea";

/** The report dialogs' field box and its small heading, on the modal's own dark palette. */
const BOX = "rounded-2xl border border-border bg-muted/40 p-4";
const LABEL = "block text-[11px] font-semibold uppercase tracking-[0.2em] text-muted-foreground";
const PILL = "h-11 rounded-full px-5 text-sm font-semibold";

/**
 * "Report a bug", in the profile menu's Help and nowhere else: a few words and,
 * if it helps, one picture, for the people who build the product. Nothing of the
 * conversations goes with it, and the form says so.
 *
 * The picture can be chosen, pasted or dropped anywhere on the card. What was
 * written stays when the form is closed or sending fails.
 */
export default function ProblemReportDialog({
  open,
  onClose,
  userId,
}: {
  open: boolean;
  onClose: () => void;
  userId: string | null;
}) {
  const { t } = useTranslation(["reporting", "common"]);
  const form = useProblemReport(userId, open);
  const sending = form.state === "sending";
  // A report on its way is never left half sent by a click outside or by Esc.
  const close = () => {
    if (!sending) onClose();
  };

  return (
    <PremiumModalShell open={open} onClose={close} closeLabel={t("problem.close")} className="max-w-xl">
      {form.state === "sent" ? (
        <Sent onClose={onClose} />
      ) : (
        <ProblemForm form={form} sending={sending} onCancel={close} />
      )}
    </PremiumModalShell>
  );
}

/** It arrived. The button takes the focus, so Enter closes and a reader hears what happened. */
function Sent({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation(["reporting", "common"]);
  return (
    <div role="status" className="flex flex-col items-center gap-3 px-6 py-12 text-center">
      <CheckCircle2 className="size-10 text-success" aria-hidden />
      <h3 className="text-2xl font-semibold tracking-tight text-foreground">{t("problem.sentTitle")}</h3>
      <p className="max-w-sm text-sm text-muted-foreground">{t("problem.sentBody")}</p>
      <Button
        type="button"
        autoFocus
        onClick={onClose}
        className={cn(PILL, "mt-3 bg-foreground text-background hover:bg-foreground/90")}
      >
        {t("common:actions.close")}
      </Button>
    </div>
  );
}

function ProblemForm({
  form,
  sending,
  onCancel,
}: {
  form: ReturnType<typeof useProblemReport>;
  sending: boolean;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["reporting", "common"]);
  const { bytes } = useFormatters();
  const wordsId = useId();
  const pictureId = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const wordsRef = useRef<HTMLTextAreaElement>(null);
  const [dropping, setDropping] = useState(false);

  // The menu this opens from holds on to the focus until it has faded out, and a
  // button that is disabled while sending lets go of it: whenever nothing has
  // the focus, the field takes it, so the keyboard never ends up behind the form.
  useEffect(() => {
    const takeFocus = () =>
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) wordsRef.current?.focus({ preventScroll: true });
      });
    takeFocus();
    document.addEventListener("focusout", takeFocus);
    return () => document.removeEventListener("focusout", takeFocus);
  }, [sending]);

  const take = (files: FileList | null): boolean => {
    const file = files?.[0];
    if (file && !sending) form.choosePicture(file);
    return Boolean(file);
  };
  const onPaste = (event: ClipboardEvent) => {
    if (take(event.clipboardData.files)) event.preventDefault();
  };
  const onDragOver = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDropping(!sending);
  };
  const onDrop = (event: DragEvent) => {
    setDropping(false);
    if (take(event.dataTransfer.files)) event.preventDefault();
  };
  const onDragLeave = (event: DragEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    void form.send();
  };
  const removePicture = () => {
    form.removePicture();
    // The button that was pressed is gone with the picture.
    wordsRef.current?.focus();
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void form.send();
      }}
      onPaste={onPaste}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      aria-busy={sending}
      className="flex min-h-0 flex-col"
    >
      <div className="flex shrink-0 items-start gap-4 border-b border-border px-6 py-5 pr-16 md:px-7">
        <div className="mt-1 hidden h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-border bg-muted/60 text-foreground sm:flex">
          <Bug className="h-5 w-5" aria-hidden />
        </div>
        <div className="min-w-0">
          <h3 className="text-2xl font-semibold leading-tight tracking-tight text-foreground md:text-[2rem]">
            {t("problem.title")}
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">{t("problem.intro", { product: PRODUCT_NAME })}</p>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-6 py-5 slim-scrollbar md:px-7">
        <div className={BOX}>
          <label htmlFor={wordsId} className={LABEL}>
            {t("problem.words")}
          </label>
          <Textarea
            id={wordsId}
            ref={wordsRef}
            autoFocus
            value={form.words}
            onChange={(event) => form.setWords(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t("problem.wordsPlaceholder")}
            disabled={sending}
            maxLength={MAX_WORDS}
            className="mt-2 min-h-[8.5rem] resize-none rounded-xl bg-background/50 leading-6 max-md:text-base"
          />
          <p className="mt-2 text-right text-[11px] tabular-nums text-muted-foreground">
            {form.words.length}/{MAX_WORDS}
          </p>
        </div>

        <div className={cn(BOX, "transition-colors", dropping && "border-primary bg-primary/10")}>
          <p id={pictureId} className={LABEL}>
            {t("problem.picture")}
          </p>
          <input
            ref={fileRef}
            type="file"
            accept={PICTURE_TYPES.join(",")}
            aria-labelledby={pictureId}
            hidden
            onChange={(event) => {
              take(event.target.files);
              // So the same file can be chosen again after it was removed.
              event.target.value = "";
            }}
          />
          {form.picture ? (
            <div className="mt-3 flex items-center gap-3">
              <img
                src={form.picture.url}
                alt={t("problem.pictureAlt")}
                className="h-20 w-28 shrink-0 rounded-xl border border-border bg-background object-contain"
              />
              <div className="min-w-0 flex-1 text-sm">
                <p className="truncate font-medium text-foreground">{form.picture.file.name}</p>
                <p className="text-xs text-muted-foreground">{bytes(form.picture.file.size)}</p>
              </div>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t("problem.removePicture")}
                disabled={sending}
                onClick={removePicture}
                className="h-11 w-11 shrink-0 rounded-full"
              >
                <X size={18} aria-hidden />
              </Button>
            </div>
          ) : (
            <button
              type="button"
              disabled={sending}
              onClick={() => fileRef.current?.click()}
              className="mt-3 flex min-h-11 w-full items-center gap-3 rounded-xl border border-dashed border-border px-4 py-3 text-left transition-colors hover:bg-muted/60 focus-ring disabled:opacity-50"
            >
              <ImagePlus className="size-5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-foreground">{t("problem.addPicture")}</span>
                <span className="block text-xs text-muted-foreground">{t("problem.pictureHint")}</span>
              </span>
            </button>
          )}
        </div>

        <div className="space-y-1 px-1 text-xs leading-5 text-muted-foreground">
          <p>
            {t("problem.goesAlong", {
              details: [form.version ? `${PRODUCT_NAME} ${form.version}` : null, form.device]
                .filter(Boolean)
                .join(", "),
            })}
          </p>
          <p>{t("problem.nothingElse")}</p>
        </div>
      </div>

      <div className="shrink-0 space-y-3 border-t border-border px-6 py-4 md:px-7">
        {form.notice ? (
          <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <NoticeText notice={form.notice} />
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            disabled={!form.canSend}
            className={cn(PILL, "min-w-[8.75rem] bg-foreground text-background hover:bg-foreground/90")}
          >
            {sending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Send className="size-4" aria-hidden />}
            {sending ? t("problem.sending") : t("problem.send")}
          </Button>
          <Button type="button" variant="outline" onClick={onCancel} disabled={sending} className={PILL}>
            {t("common:actions.cancel")}
          </Button>
        </div>
      </div>
    </form>
  );
}

function NoticeText({ notice }: { notice: ProblemNotice }): ReactNode {
  const { t } = useTranslation("reporting");
  return (
    <span>
      {notice.kind === "tooMany"
        ? t("problem.tooMany", { count: notice.minutes })
        : t(`problem.${notice.kind}`)}
    </span>
  );
}
