import * as React from "react";
import { useTranslation } from "react-i18next";
import {
  fetchAttachmentPreviewBlob,
  fetchAttachmentPreviewPdf,
  fetchDocxPreviewToken,
} from "@/shared/lib/api";
import type { AttachmentOut, MessageOut } from "@/shared/lib/types";
import { fileTypeOf } from "@/shared/lib/fileKind";
import { i18n } from "@/shared/lib/i18n";
import { SCRIM } from "@/shared/lib/motion/panels";
import { cn } from "@/shared/lib/utils";
import { ModalLayer } from "@/shared/ui/modal-layer";
import {
  classifyAttachmentPreview,
  CodeTextPreview,
  CsvPreview,
  DocxPreview,
  JsonPreview,
  MarkdownPreview,
  PdfPreview,
  PreviewHeader,
  PreviewLoading,
  PreviewMessage,
  SpreadsheetPreview,
  type AttachmentPreviewDescriptor,
  type AttachmentPreviewMeta,
} from "@/features/attachments/components/attachment_preview_parts";
import { previewSubtitle } from "@/features/attachments/lib/previewSubtitle";
import type { WorkbookModel } from "@/features/attachments/lib/workbookModel";
import { parseWorkbook } from "@/features/attachments/lib/workbookParser";

type AttachmentLike = AttachmentOut | Record<string, unknown> | File | string;

/**
 * What the panel previews. Only the message's id is read (the blob routes are
 * keyed by it), so a caller outside a chat — the Artifacts page — can pass just
 * `{ id }` instead of a whole message.
 */
export type AttachmentPreviewTarget = {
  attachment: AttachmentLike;
  message: Pick<MessageOut, "id">;
};

type AttachmentPreviewPanelProps = {
  preview: AttachmentPreviewTarget | null;
  userId?: string | null;
  conversationId?: string | null;
  onClose: () => void;
  onDownload: (attachment: AttachmentLike, message: Pick<MessageOut, "id">) => void;
};

type PreviewState =
  | { status: "idle"; meta: AttachmentPreviewMeta; descriptor: AttachmentPreviewDescriptor }
  | { status: "loading"; meta: AttachmentPreviewMeta; descriptor: AttachmentPreviewDescriptor }
  | {
      status: "error";
      meta: AttachmentPreviewMeta;
      descriptor: AttachmentPreviewDescriptor;
      error: string;
    }
  | {
      status: "ready";
      meta: AttachmentPreviewMeta;
      descriptor: AttachmentPreviewDescriptor;
      /** The Microsoft Office viewer's URL: the fallback when the server's PDF render fails. */
      previewUrl?: string;
      /** A PDF's bytes, typed `application/pdf` — a PDF file, or an Office file the server rendered. */
      pdf?: Blob;
      /** An Excel workbook parsed in the browser, drawn as a spreadsheet. */
      workbook?: WorkbookModel;
      text?: string;
    };

function extractAttachmentMeta(attachment: AttachmentLike): AttachmentPreviewMeta {
  if (typeof attachment === "string") {
    return { name: attachment, mime: "" };
  }

  if (attachment instanceof File) {
    return {
      name: attachment.name,
      mime: attachment.type ?? "",
      size: attachment.size,
      file: attachment,
    };
  }

  const candidate = attachment as {
    name?: string;
    file_name?: string;
    id?: string;
    attachmentId?: string;
    mime?: string;
    mime_type?: string;
    blobId?: string;
    blob_id?: string;
    size?: number;
    size_bytes?: number;
    file?: File;
  };

  return {
    name: candidate.name ?? candidate.file_name ?? candidate.file?.name ?? i18n.t("attachments:preview.unknownFile"),
    mime: candidate.mime ?? candidate.mime_type ?? candidate.file?.type ?? "",
    blobId: candidate.blobId ?? candidate.blob_id,
    attachmentId: candidate.attachmentId ?? candidate.id,
    size: candidate.size ?? candidate.size_bytes ?? candidate.file?.size,
    file: candidate.file,
  };
}

function shouldReadText(descriptor: AttachmentPreviewDescriptor) {
  return ["markdown", "json", "csv", "code", "text"].includes(descriptor.kind);
}

function renderReadyState(
  state: Extract<PreviewState, { status: "ready" }>,
  onPageCount: (pages: number) => void,
) {
  const { descriptor, meta, previewUrl, text } = state;

  if (!descriptor.previewable) {
    return null;
  }

  if (state.workbook) {
    return <SpreadsheetPreview name={meta.name} workbook={state.workbook} />;
  }

  if (state.pdf) {
    return <PdfPreview name={meta.name} data={state.pdf} onPageCount={onPageCount} />;
  }

  if (
    (descriptor.kind === "docx" || descriptor.kind === "xlsx" || descriptor.kind === "pptx") &&
    previewUrl
  ) {
    return <DocxPreview name={meta.name} viewerUrl={previewUrl} />;
  }

  if (descriptor.kind === "markdown" && text != null) {
    return <MarkdownPreview content={text} />;
  }

  if (descriptor.kind === "json" && text != null) {
    return <JsonPreview content={text} />;
  }

  if (descriptor.kind === "csv" && text != null) {
    return <CsvPreview content={text} />;
  }

  if ((descriptor.kind === "code" || descriptor.kind === "text") && text != null) {
    return <CodeTextPreview content={text} language={descriptor.language} />;
  }

  return null;
}

export default function AttachmentPreviewPanel({
  preview,
  userId,
  conversationId,
  onClose,
  onDownload,
}: AttachmentPreviewPanelProps) {
  const { t } = useTranslation("attachments");
  const open = Boolean(preview);
  const meta = React.useMemo(
    () => (preview ? extractAttachmentMeta(preview.attachment) : null),
    [preview],
  );
  const descriptor = React.useMemo(
    () => classifyAttachmentPreview(meta ?? { name: "", mime: "" }),
    [meta],
  );
  const [state, setState] = React.useState<PreviewState>({
    status: "idle",
    meta: { name: "", mime: "" },
    descriptor,
  });
  /** The open PDF's page count (also an Office file's), for the header. */
  const [pageCount, setPageCount] = React.useState<number | null>(null);
  const cardRef = React.useRef<HTMLDivElement>(null);
  const titleId = React.useId();

  // Focus moves into the dialog when it opens (so Tab starts inside it and
  // screen readers announce it) and back to whatever opened it when it closes.
  React.useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const card = cardRef.current;
    if (card && !card.contains(document.activeElement)) card.focus({ preventScroll: true });
    return () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);

  React.useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, open]);

  React.useEffect(() => {
    setPageCount(null);
    if (!preview || !meta) {
      setState({ status: "idle", meta: { name: "", mime: "" }, descriptor });
      return;
    }

    let cancelled = false;
    const controller = new AbortController();

    const loadPreview = async () => {
      if (!descriptor.previewable) {
        setState({ status: "ready", meta, descriptor });
        return;
      }

      if (descriptor.kind === "pdf") {
        if (meta.file) {
          // pdf.js only ever parses these bytes as a PDF; nothing navigates to them.
          setState({ status: "ready", meta, descriptor, pdf: meta.file });
          return;
        }

        if (!userId || !conversationId || !meta.blobId) {
          setState({
            status: "error",
            meta,
            descriptor,
            error: i18n.t("attachments:preview.unavailableForAttachment"),
          });
          return;
        }

        setState({ status: "loading", meta, descriptor });
        try {
          const pdfBytes = await fetchAttachmentPreviewBlob({
            userId,
            conversationId,
            messageId: preview.message.id,
            blobId: meta.blobId,
          });
          if (cancelled) return;
          // Typed application/pdf whatever the stored MIME says, and handed to
          // pdf.js as data: the bytes are parsed as a PDF and drawn on canvases,
          // never loaded as a document, so a blob whose bytes are HTML/SVG can
          // never run in the app's origin — the stored-XSS guard.
          setState({
            status: "ready",
            meta,
            descriptor,
            pdf: new Blob([pdfBytes], { type: "application/pdf" }),
          });
        } catch (error) {
          if (!cancelled) {
            setState({
              status: "error",
              meta,
              descriptor,
              error: error instanceof Error ? error.message : i18n.t("attachments:preview.failed"),
            });
          }
        }
        return;
      }

      if (descriptor.kind === "xlsx") {
        // A workbook is drawn as a spreadsheet from its own bytes, parsed in a
        // worker (ExcelJS; formulas never evaluated). When that cannot be done
        // — no bytes, a file the parser refuses — the server's PDF render below
        // takes over, as for any Office file.
        const canFetch = Boolean(userId && conversationId && meta.blobId);
        if (meta.file || canFetch) {
          setState({ status: "loading", meta, descriptor });
          try {
            const bytes =
              meta.file ??
              (await fetchAttachmentPreviewBlob({
                userId: userId as string,
                conversationId: conversationId as string,
                messageId: preview.message.id,
                blobId: meta.blobId as string,
              }));
            if (cancelled) return;
            const workbook = await parseWorkbook(bytes, controller.signal);
            if (cancelled) return;
            setState({ status: "ready", meta, descriptor, workbook });
            return;
          } catch {
            if (cancelled) return;
          }
        }
      }

      if (descriptor.kind === "docx" || descriptor.kind === "xlsx" || descriptor.kind === "pptx") {
        if (meta.file) {
          setState({
            status: "error",
            meta,
            descriptor,
            error: i18n.t("attachments:preview.unavailableLocal", { kind: descriptor.label }),
          });
          return;
        }

        if (!userId || !conversationId || !meta.blobId) {
          setState({
            status: "error",
            meta,
            descriptor,
            error: i18n.t("attachments:preview.unavailableForAttachment"),
          });
          return;
        }

        setState({ status: "loading", meta, descriptor });

        // Plan 44, Phase 4.5: the server renders the file to PDF in the
        // sandbox box (LibreOffice), shown in the app's own pdf.js viewer — no
        // file leaves for Microsoft's viewer. When the box can't (503), is
        // too slow (504) or anything else fails, the old preview takes over.
        if (meta.attachmentId) {
          try {
            const pdfBytes = await fetchAttachmentPreviewPdf(userId, meta.attachmentId);
            if (cancelled) return;
            // Typed as a PDF whatever came back and only parsed by pdf.js
            // (the same guard as above).
            setState({
              status: "ready",
              meta,
              descriptor,
              pdf: new Blob([pdfBytes], { type: "application/pdf" }),
            });
            return;
          } catch {
            if (cancelled) return;
          }
        }

        try {
          const { token } = await fetchDocxPreviewToken({
            userId,
            conversationId,
            messageId: preview.message.id,
            blobId: meta.blobId,
          });
          const publicDocUrl = `${window.location.origin}/api/v1/attachments/public/${token}`;
          const viewerUrl = `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(publicDocUrl)}`;
          if (!cancelled) {
            setState({ status: "ready", meta, descriptor, previewUrl: viewerUrl });
          }
        } catch (error) {
          if (!cancelled) {
            setState({
              status: "error",
              meta,
              descriptor,
              error: error instanceof Error ? error.message : i18n.t("attachments:preview.failed"),
            });
          }
        }
        return;
      }

      setState({ status: "loading", meta, descriptor });

      try {
        if (!meta.file && (!userId || !conversationId || !meta.blobId)) {
          throw new Error(i18n.t("attachments:preview.unavailableForAttachment"));
        }
        const blob =
          meta.file ??
          (await fetchAttachmentPreviewBlob({
            userId: userId as string,
            conversationId: conversationId as string,
            messageId: preview.message.id,
            blobId: meta.blobId as string,
          }));
        const text = shouldReadText(descriptor) ? await blob.text() : undefined;
        if (!cancelled) {
          setState({ status: "ready", meta, descriptor, text });
        }
      } catch (error) {
        if (!cancelled) {
          setState({
            status: "error",
            meta,
            descriptor,
            error: error instanceof Error ? error.message : i18n.t("attachments:preview.failed"),
          });
        }
      }
    };

    void loadPreview();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [conversationId, descriptor, meta, preview, userId]);

  const handleDownload = () => {
    if (preview) onDownload(preview.attachment, preview.message);
  };
  const readyContent = state.status === "ready" ? renderReadyState(state, setPageCount) : null;
  const sheetCount =
    state.status === "ready" && state.workbook ? state.workbook.sheets.length : null;
  const subtitle = meta ? previewSubtitle(descriptor, meta.size, pageCount, sheetCount) : "";
  // Copy is for the text kinds, once their text is in.
  const copyText = state.status === "ready" && state.pdf == null ? state.text : undefined;

  // Appears and leaves with the shared panel motion; the card keeps the file it
  // showed while it leaves. One surface on the theme's tokens: the header row,
  // then the file itself — no inner card. On a phone it is a full-height sheet.
  return (
    <ModalLayer
      open={Boolean(open && preview && meta)}
      onBackdropClick={onClose}
      className="z-50 items-end p-0 pt-3 sm:items-center sm:p-5"
      backdropClassName={cn(SCRIM, "backdrop-blur-sm")}
      cardRef={cardRef}
      cardProps={{ role: "dialog", "aria-modal": true, "aria-labelledby": titleId, tabIndex: -1 }}
      cardClassName="flex h-full w-full flex-col overflow-hidden rounded-t-[1.4rem] border border-b-0 border-border/60 bg-background text-foreground shadow-2xl outline-none sm:h-[min(94vh,64rem)] sm:w-[min(96vw,76rem)] sm:rounded-[1.4rem] sm:border-b"
    >
      {meta ? (
        <>
          <PreviewHeader
            titleId={titleId}
            name={meta.name}
            fileType={fileTypeOf(meta.mime, meta.name)}
            subtitle={subtitle}
            copyText={copyText}
            onDownload={handleDownload}
            onClose={onClose}
          />

          <div className="relative min-h-0 flex-1">
            {state.status === "loading" ? <PreviewLoading /> : null}

            {state.status === "error" ? (
              <PreviewMessage
                title={t("preview.unavailable")}
                description={state.error}
                tone="error"
                onDownload={handleDownload}
              />
            ) : null}

            {state.status === "ready" && !descriptor.previewable ? (
              <PreviewMessage
                title={t("preview.unavailable")}
                description={descriptor.reason ?? t("preview.openNatively")}
                onDownload={handleDownload}
              />
            ) : null}

            {state.status === "ready" && descriptor.previewable && !readyContent ? (
              <PreviewMessage
                title={t("preview.unavailable")}
                description={t("preview.notRendered")}
                tone="error"
                onDownload={handleDownload}
              />
            ) : null}

            {readyContent}
          </div>
        </>
      ) : null}
    </ModalLayer>
  );
}
