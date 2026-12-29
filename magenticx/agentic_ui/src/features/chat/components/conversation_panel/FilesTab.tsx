/**
 * The panel's Files tab: what the agent made for the user and what the user
 * gave, on the branch on screen. A file opens the way it does in the answer
 * (`ArtifactCard`): a document in the canvas, a picture larger, anything the
 * preview can show in it, the rest downloads.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Files } from "lucide-react";

import { classifyAttachmentPreview } from "@/features/attachments/components/attachment_preview_parts/registry";
import { useCanvasOpener } from "@/features/chat/lib/canvasOpener";
import type { PanelFile } from "@/features/chat/lib/conversationPanel";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { useAttachmentObjectUrl } from "@/shared/hooks/useAttachmentObjectUrl";
import { canvasDocumentPath } from "@/shared/lib/canvasDocuments";
import { fileExtension, fileIcon, fileIconTone, fileTypeOf } from "@/shared/lib/fileKind";
import type { AttachmentOut, MessageOut } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { ImageLightbox } from "@/shared/ui/ImageLightbox";
import { EmptyTab, PanelGroup, PanelRow, ROW_ICON } from "./PanelParts";

export type FileActions = {
  onPreview: (attachment: AttachmentOut, message: MessageOut) => void;
  onDownload: (attachment: AttachmentOut, message: MessageOut) => void;
  onLoad: (attachment: AttachmentOut, message: MessageOut) => Promise<Blob>;
};

export function FilesTab({
  outputs,
  uploads,
  actions,
  onLeave,
}: {
  outputs: PanelFile[];
  uploads: PanelFile[];
  actions: FileActions;
  /** The file opens where the panel stands over it: the panel steps aside. */
  onLeave: () => void;
}) {
  const { t } = useTranslation("chat");
  const isMobile = useIsMobile();
  const openCanvas = useCanvasOpener();
  const [picture, setPicture] = useState<PanelFile | null>(null);
  const pictureUrl = useAttachmentObjectUrl(
    picture ? () => actions.onLoad(picture.attachment, picture.message) : null,
    picture?.attachment.blobId ?? null,
    () => setPicture(null),
  );

  if (!outputs.length && !uploads.length) {
    return <EmptyTab icon={Files} title={t("panel.empty.files.title")} text={t("panel.empty.files.text")} />;
  }

  const open = (file: PanelFile) => {
    const { attachment, message } = file;
    const path =
      attachment.origin === "generated"
        ? canvasDocumentPath({ fileName: attachment.name, sourcePath: attachment.sourcePath })
        : null;
    if (path && openCanvas) {
      onLeave();
      openCanvas(path);
    } else if (fileTypeOf(attachment.mime, attachment.name) === "image") {
      setPicture(file);
    } else if (!isMobile && classifyAttachmentPreview(attachment).previewable) {
      onLeave();
      actions.onPreview(attachment, message);
    } else {
      actions.onDownload(attachment, message);
    }
  };

  const row = (file: PanelFile) => {
    const { name, mime, blobId } = file.attachment;
    const type = fileTypeOf(mime, name);
    const Icon = fileIcon(type, name);
    const extension = fileExtension(name);
    return (
      <PanelRow
        key={file.key}
        icon={<Icon className={cn(ROW_ICON, fileIconTone(type, name))} strokeWidth={1.8} aria-hidden />}
        name={extension ? name.slice(0, -(extension.length + 1)) : name}
        end={extension}
        label={t("panel.openFile", { name })}
        // Not stored yet (its message is still being sent): nothing to open.
        onOpen={blobId ? () => open(file) : undefined}
      />
    );
  };

  return (
    <>
      <PanelGroup title={t("panel.outputs")} count={outputs.length}>
        {outputs.map(row)}
      </PanelGroup>
      <PanelGroup title={t("panel.yourFiles")} count={uploads.length}>
        {uploads.map(row)}
      </PanelGroup>
      <ImageLightbox
        src={picture ? pictureUrl : null}
        filename={picture?.attachment.name ?? ""}
        alt={picture?.attachment.summary || (picture?.attachment.name ?? "")}
        onClose={() => setPicture(null)}
      />
    </>
  );
}
