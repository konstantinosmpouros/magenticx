import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { Card } from "@/shared/ui/card";
import { DARK_SCRIM } from "@/shared/lib/motion/panels";
import { ModalLayer } from "@/shared/ui/modal-layer";
import { BrandLogo } from "@/shared/ui/brand-logo";
import { DatePicker } from "@/shared/ui/date-picker";
import { CalendarDays, Check, Copy, Download, Link2, Loader2, LockKeyhole, X } from "lucide-react";
import type { ConversationShareMode, MessageOut } from "@/shared/lib/types";
import { toDateValue } from "@/shared/lib/utils";
import { PRODUCT_NAME } from "@/shared/lib/consts";
import { MessageContent } from "@/features/chat/components/message_parts/Content";
import { SHARE_PICKER_SURFACE } from "@/features/sharing/lib/consts";

type ShareConversationDialogProps = {
  open: boolean;
  title?: string | null;
  message: MessageOut | null;
  creating?: boolean;
  exportingPdf?: boolean;
  linkCreated?: boolean;
  copied?: boolean;
  shareMode: ConversationShareMode;
  forceFullConversation?: boolean;
  expiresAt: Date | null;
  onShareModeChange: (mode: ConversationShareMode) => void;
  onExpiresAtChange: (value: Date | null) => void;
  onClose: () => void;
  onCreateLink: () => void;
  onDownloadPdf: () => void;
};

/**
 * The share panel. It appears and leaves with the shared panel motion
 * (ModalLayer); the card keeps the last message it showed while it leaves.
 */
export default function ShareConversationDialog(props: ShareConversationDialogProps) {
  const { open, message, onClose } = props;
  return (
    <ModalLayer
      open={open && message !== null}
      onBackdropClick={onClose}
      className="z-[60] min-h-[100dvh] px-4 py-6"
      backdropClassName={DARK_SCRIM}
      cardClassName="w-full max-w-[43rem]"
    >
      {message ? <ShareConversationCard {...props} message={message} /> : null}
    </ModalLayer>
  );
}

function ShareConversationCard({
  title,
  message,
  creating = false,
  exportingPdf = false,
  linkCreated = false,
  copied = false,
  shareMode,
  forceFullConversation = false,
  expiresAt,
  onShareModeChange,
  onExpiresAtChange,
  onClose,
  onCreateLink,
  onDownloadPdf,
}: Omit<ShareConversationDialogProps, "open" | "message"> & { message: MessageOut }) {
  const { t } = useTranslation("sharing");
  const buttonText = creating
    ? t("dialog.creating")
    : copied
      ? t("dialog.copied")
      : linkCreated
        ? t("dialog.copyLink")
        : t("dialog.createLink");
  const modeOptions: Array<{ value: ConversationShareMode; label: string }> = [
    { value: "full", label: t("dialog.modes.full") },
    { value: "branch", label: t("dialog.modes.branch") },
    { value: "message", label: t("dialog.modes.message") },
  ];

  const expiryValue = expiresAt && !Number.isNaN(expiresAt.getTime()) ? toDateValue(expiresAt) : "";
  const setExpiryInDays = (days: number) => {
    const next = new Date();
    next.setDate(next.getDate() + days);
    onExpiresAtChange(next);
  };

  return (
    <Card className="relative overflow-hidden rounded-[1.6rem] border border-white/[0.14] bg-[#151515] text-white shadow-[0_28px_100px_rgba(0,0,0,0.72)]">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-white/20" />
      <Button
        size="icon"
        variant="ghost"
        aria-label={t("dialog.close")}
        onClick={onClose}
        className="absolute right-5 top-5 z-20 h-9 w-9 rounded-full text-white/65 shadow-sm transition hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/35 focus-visible:ring-offset-0 focus-visible:outline-none"
      >
        <X size={18} />
      </Button>

      <div className="px-6 pt-6 md:px-7 md:pt-7">
        <div className="flex items-start gap-4 border-b border-white/10 pb-5 pr-12">
          <div className="mt-1 hidden h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-white/[0.12] bg-white/[0.06] text-white/80 sm:flex">
            <Link2 className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-white/45">
              <LockKeyhole className="h-3.5 w-3.5" />
              <span>{t("dialog.eyebrow")}</span>
            </div>
            <h3 className="line-clamp-2 text-2xl font-semibold leading-tight tracking-tight md:text-[2rem]">
              {title || t("dialog.untitled")}
            </h3>
          </div>
        </div>
      </div>

      <div className="px-6 py-5 md:px-7">
        {!forceFullConversation && (
          <div className="mb-4 grid grid-cols-3 gap-1 rounded-2xl border border-white/[0.12] bg-white/[0.045] p-1.5 text-xs font-semibold text-white/62 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] sm:text-sm">
            {modeOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                disabled={creating}
                onClick={() => shareMode !== option.value && onShareModeChange(option.value)}
                className={`relative touch-hit h-10 rounded-xl px-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/35 disabled:pointer-events-none disabled:opacity-50 ${
                  shareMode === option.value
                    ? "bg-white text-black shadow-[0_8px_24px_rgba(0,0,0,0.28)]"
                    : "hover:bg-white/[0.08] hover:text-white"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        )}

        <div className="mb-4 rounded-2xl border border-white/[0.12] bg-white/[0.045] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1">
              <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-white/48">
                <CalendarDays className="h-3.5 w-3.5" />
                <span>{t("dialog.expiration")}</span>
              </div>
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-black/20 p-1 text-xs font-semibold text-white/62">
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => setExpiryInDays(30)}
                  className="relative touch-hit h-9 rounded-lg px-3 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/35 hover:bg-white/[0.08] hover:text-white disabled:pointer-events-none disabled:opacity-50"
                >
                  {t("dialog.oneMonth")}
                </button>
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => setExpiryInDays(7)}
                  className="relative touch-hit h-9 rounded-lg px-3 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/35 hover:bg-white/[0.08] hover:text-white disabled:pointer-events-none disabled:opacity-50"
                >
                  {t("dialog.sevenDays")}
                </button>
              </div>
            </div>
            <div className="sm:w-[12.5rem]">
              <label
                htmlFor="share-expiry-date"
                className="mb-2 block text-[11px] font-semibold uppercase tracking-[0.18em] text-white/40"
              >
                {t("dialog.date")}
              </label>
              {/* The card is charcoal in every theme: the trigger takes its colours, the popover its palette. */}
              <DatePicker
                id="share-expiry-date"
                value={expiryValue}
                min={toDateValue(new Date())}
                disabled={creating}
                onChange={(value) => onExpiresAtChange(new Date(`${value}T23:59:59`))}
                aria-label={t("dialog.dateLabel")}
                className="h-11 border-white/[0.13] bg-black/25 font-medium text-white ring-offset-0 focus-visible:ring-white/35 focus-visible:ring-offset-0 [@media(hover:hover)]:hover:border-white/25 data-[state=open]:border-white/40"
                surface={SHARE_PICKER_SURFACE}
              />
            </div>
          </div>
        </div>

        <div className="relative min-h-[15.5rem] overflow-hidden rounded-2xl border border-white/[0.12] bg-[#252525] p-5 text-base leading-7 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.07)] md:min-h-[17rem] md:p-6">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-white/15" />
          <div className="max-h-[12.5rem] overflow-hidden text-white/92 [&_[data-streamdown=inline-code]]:bg-white/[0.14] [&_[data-streamdown=inline-code]]:text-inherit [mask-image:linear-gradient(to_bottom,black_78%,transparent_100%)] md:max-h-[14rem]">
            <MessageContent message={message} isEditing={false} />
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between gap-4 px-6 pb-6 md:px-7 md:pb-7">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            onClick={onCreateLink}
            disabled={creating || exportingPdf}
            className={`h-11 min-w-[8.75rem] rounded-full px-5 text-sm font-semibold shadow-lg transition-all duration-300 active:scale-95 ${
              copied
                ? "scale-[1.04] bg-emerald-500 text-white shadow-emerald-500/25 hover:bg-emerald-500"
                : "bg-white text-black shadow-white/10 hover:scale-[1.03] hover:bg-white/90"
            }`}
          >
            {creating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : copied ? (
              <Check className="h-4 w-4" />
            ) : linkCreated ? (
              <Copy className="h-4 w-4" />
            ) : (
              <Link2 className="h-4 w-4" />
            )}
            {buttonText}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={onDownloadPdf}
            disabled={creating || exportingPdf}
            className="h-11 rounded-full border-white/[0.14] bg-white/[0.06] px-5 text-sm font-semibold text-white shadow-lg transition hover:scale-[1.03] hover:bg-white/[0.1] hover:text-white active:scale-95"
          >
            {exportingPdf ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            {exportingPdf ? t("dialog.exporting") : t("dialog.downloadPdf")}
          </Button>
        </div>

        {/* The card is dark in every theme; the mark is shown as designed, never mirrored. */}
        <BrandLogo
          on="dark"
          animated="gentle"
          label={t("dialog.logo", { product: PRODUCT_NAME })}
          className="h-9 w-9 opacity-95 md:h-10 md:w-10"
        />
      </div>
    </Card>
  );
}
