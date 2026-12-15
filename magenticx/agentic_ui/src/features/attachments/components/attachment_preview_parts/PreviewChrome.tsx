import * as React from "react";
import { Check, Copy, Download, FileType2, Loader2, X, XCircle } from "lucide-react";
import { useTranslation } from "react-i18next";

import { fileIcon, fileIconTone } from "@/shared/lib/fileKind";
import type { UserFileType } from "@/shared/lib/types";
import { PREVIEW_GHOST_BUTTON } from "@/features/attachments/lib/previewStyles";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";

type HeaderButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
};

function HeaderButton({ label, className, children, ...props }: HeaderButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(PREVIEW_GHOST_BUTTON, "h-9 gap-2 rounded-lg text-[13.5px] font-medium", className)}
      {...props}
    >
      {children}
    </button>
  );
}

/** Copies the file's text; the icon turns into a check for a moment once it did. */
function CopyTextButton({ text }: { text: string }) {
  const { t } = useTranslation(["attachments", "common"]);
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // The clipboard can be refused (no permission, an insecure context);
      // the button simply does not confirm.
    }
  };

  return (
    <HeaderButton label={copied ? t("preview.copied") : t("common:actions.copy")} className="w-9" onClick={() => void handleCopy()}>
      {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
    </HeaderButton>
  );
}

type PreviewHeaderProps = {
  titleId: string;
  name: string;
  fileType: UserFileType;
  subtitle: string;
  /** The file's text, for the Copy button; text files only. */
  copyText?: string;
  onDownload: () => void;
  onClose: () => void;
};

/**
 * The preview's one header row: the file's type icon, its name and "type ·
 * size", then Copy (text files), Download and Close. Download keeps its label
 * from `sm` up; on a phone every action is an icon.
 */
export function PreviewHeader({
  titleId,
  name,
  fileType,
  subtitle,
  copyText,
  onDownload,
  onClose,
}: PreviewHeaderProps) {
  const { t } = useTranslation("attachments");
  const Icon = fileIcon(fileType, name);
  return (
    <header className="flex h-16 shrink-0 items-center gap-3 border-b border-border/50 pl-4 pr-3 sm:px-5">
      <span
        className={cn(
          "grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-muted/50",
          fileIconTone(fileType, name),
        )}
      >
        <Icon className="h-[18px] w-[18px]" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <h2 id={titleId} className="truncate text-[15px] font-semibold tracking-tight text-foreground">
          {name}
        </h2>
        {subtitle ? <p className="truncate text-xs text-muted-foreground">{subtitle}</p> : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {copyText != null ? <CopyTextButton text={copyText} /> : null}
        <HeaderButton label={t("preview.download")} className="w-9 sm:w-auto sm:px-3" onClick={onDownload}>
          <Download className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">{t("preview.download")}</span>
        </HeaderButton>
        <span className="mx-1 h-5 w-px bg-border/70" aria-hidden />
        <HeaderButton label={t("preview.close")} className="w-9" onClick={onClose}>
          <X className="h-[18px] w-[18px]" aria-hidden />
        </HeaderButton>
      </div>
    </header>
  );
}

/** A quiet "opening" state over the body, on the panel's own surface. */
export function PreviewLoading({ label }: { label?: string }) {
  const { t } = useTranslation("attachments");
  return (
    <div
      role="status"
      className="absolute inset-0 z-10 flex items-center justify-center bg-background/70 backdrop-blur-[2px]"
    >
      <div className="flex items-center gap-2.5 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden />
        <span>{label ?? t("preview.opening")}</span>
      </div>
    </div>
  );
}

type PreviewMessageProps = {
  title: string;
  description?: string;
  onDownload?: () => void;
  tone?: "default" | "error";
};

/** Why a file shows no preview, with the way to open it anyway: download it. */
export function PreviewMessage({
  title,
  description,
  onDownload,
  tone = "default",
}: PreviewMessageProps) {
  const { t } = useTranslation("attachments");
  const Icon = tone === "error" ? XCircle : FileType2;
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="max-w-md text-center">
        <div
          className={cn(
            "mx-auto mb-4 grid h-12 w-12 place-items-center rounded-2xl",
            tone === "error" ? "bg-destructive/10 text-destructive" : "bg-muted/60 text-muted-foreground",
          )}
        >
          <Icon className="h-6 w-6" aria-hidden />
        </div>
        <h3 className="text-base font-semibold text-foreground">{title}</h3>
        {description ? <p className="mt-1.5 text-sm text-muted-foreground">{description}</p> : null}
        {onDownload ? (
          <Button type="button" variant="outline" className="mt-5 gap-2" onClick={onDownload}>
            <Download className="h-4 w-4" aria-hidden />
            {t("preview.downloadOriginal")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
