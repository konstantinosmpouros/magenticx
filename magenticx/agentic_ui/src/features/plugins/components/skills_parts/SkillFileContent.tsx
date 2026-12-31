import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, FileQuestion, PanelLeftClose, PanelLeftOpen } from "lucide-react";

import { CopyButton } from "@/shared/ui/copy-button";
import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import { Segmented } from "@/shared/ui/segmented";
import { triggerBrowserDownload } from "@/shared/lib/download";
import { cn } from "@/shared/lib/utils";
import type { SkillFile } from "@/shared/lib/types";
import {
  CodeTextPreview,
  CsvPreview,
} from "@/features/attachments/components/attachment_preview_parts/TextPreviews";
import { formatBytes } from "@/features/attachments/components/attachment_preview_parts/registry";
import { fileName, skillFileBlob, skillFileView } from "@/features/plugins/lib/skillFiles";
import { skillBody, skillFileBytes } from "@/features/plugins/lib/skillPage";
import { FILE_HEADER_BUTTON, TOOLBAR_PILL, TOUCH_HIT_SM } from "@/features/plugins/lib/styles";

type MarkdownMode = "rendered" | "source";

/**
 * The skill file viewer's one content panel: a header with the file's name,
 * size, Copy and Download, and the file below it, drawn by its type with the
 * renderers the chat's attachment preview uses — markdown rendered (or its
 * source), code highlighted with line numbers, CSV as a table, plain text in
 * monospace, an image inline, and anything else "Preview not available".
 * Long files scroll inside the panel, which takes the height its viewer gives it.
 * With `onToggleTree` the header leads with a button that hides or shows the
 * viewer's file tree (desktop only: the phone has a file picker instead).
 */
export function SkillFileContent({
  file,
  treeOpen = true,
  onToggleTree,
}: {
  file: SkillFile;
  treeOpen?: boolean;
  onToggleTree?: () => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const [mode, setMode] = useState<MarkdownMode>("rendered");
  const view = skillFileView(file);
  const blob = skillFileBlob(file);
  const name = fileName(file.path);
  const textual = file.encoding === "utf-8" && view.kind !== "image";
  const size = formatBytes(skillFileBytes(file));

  return (
    <section
      aria-label={file.path}
      className="flex h-full min-w-0 flex-col overflow-hidden rounded-[1.1rem] border border-border/70 bg-card"
    >
      <header
        className={cn(
          "flex min-w-0 items-center gap-2 border-b border-border/60 py-1.5 pr-2",
          onToggleTree ? "pl-4 md:pl-2" : "pl-4",
        )}
      >
        {onToggleTree ? (
          <button
            type="button"
            onClick={onToggleTree}
            aria-expanded={treeOpen}
            className={cn(FILE_HEADER_BUTTON, "hidden md:inline-flex")}
          >
            {treeOpen ? (
              <PanelLeftClose className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <PanelLeftOpen className="h-3.5 w-3.5" aria-hidden />
            )}
            <span>{treeOpen ? t("files.hide") : t("files.show")}</span>
          </button>
        ) : null}
        <span className="min-w-0 truncate font-mono text-[12.5px] font-semibold text-foreground" title={file.path}>
          {name}
        </span>
        {size ? <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{size}</span> : null}
        <span className="flex-1" aria-hidden />
        {view.kind === "markdown" ? (
          <div className="w-[9.5rem] shrink-0">
            <Segmented<MarkdownMode>
              value={mode}
              onChange={setMode}
              ariaLabel="Show markdown as"
              size="sm"
              options={[
                { id: "rendered", label: "Rendered" },
                { id: "source", label: "Source" },
              ]}
            />
          </div>
        ) : null}
        {textual ? <CopyButton text={file.content} label={t("common:actions.copy")} className={FILE_HEADER_BUTTON} /> : null}
        <button
          type="button"
          disabled={!blob}
          onClick={() => blob && triggerBrowserDownload(blob, name)}
          className={FILE_HEADER_BUTTON}
        >
          <Download className="h-3.5 w-3.5" aria-hidden />
          <span>{t("json.view.download")}</span>
        </button>
      </header>

      <div className="scrollbar-muted min-h-0 flex-1 overflow-auto">
        {view.kind === "markdown" && mode === "rendered" ? (
          <article className="px-5 py-4 text-[14px] leading-relaxed text-foreground">
            <MarkdownRenderer content={skillBody(file.content)} diagrams />
          </article>
        ) : view.kind === "markdown" ? (
          <CodeTextPreview content={file.content} language="markdown" lineNumbers />
        ) : view.kind === "code" ? (
          <CodeTextPreview content={file.content} language={view.language} lineNumbers />
        ) : view.kind === "csv" ? (
          <CsvPreview content={file.content} />
        ) : view.kind === "text" ? (
          file.content ? (
            <CodeTextPreview content={file.content} lineNumbers />
          ) : (
            <p className="px-5 py-4 text-xs text-muted-foreground">{t("files.empty")}</p>
          )
        ) : view.kind === "image" ? (
          <div className="flex min-h-full items-center justify-center bg-muted/30 p-4">
            <img src={view.src} alt={name} className="max-h-full max-w-full object-contain" />
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <FileQuestion className="h-6 w-6 text-muted-foreground" aria-hidden />
            <p className="text-sm font-medium text-foreground">{t("files.noPreview")}</p>
            <p className="text-xs text-muted-foreground">
              {blob ? t("files.downloadToOpen") : t("files.notInPreview")}
            </p>
            {blob ? (
              <button
                type="button"
                onClick={() => triggerBrowserDownload(blob, name)}
                className={cn(TOOLBAR_PILL, TOUCH_HIT_SM, "mt-1")}
              >
                <Download className="h-3.5 w-3.5" aria-hidden />
                {t("json.view.download")}
              </button>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}
