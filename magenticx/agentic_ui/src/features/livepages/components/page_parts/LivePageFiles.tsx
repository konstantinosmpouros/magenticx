/**
 * The files of a live page: its own folder, open, and the uploads it shows,
 * closed (there can be many); each file with what it is and its size. Under
 * them the total and the whole thing as a zip.
 *
 * Folders are plain disclosure buttons in nested lists: shadcn/ui and Radix
 * have no tree, and nothing here is selected or opened, so the full tree
 * pattern would only add keys to learn.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Download, Folder, LoaderCircle } from "lucide-react";

import { fileIcon, fileTypeOf } from "@/shared/lib/fileKind";
import type { LivePageVersion } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { Button } from "@/shared/ui/button";

import { fileRole, pageTree, uploadCounts, uploadsTree, type PageTreeFile, type PageTreeFolder } from "../../lib/pageFiles";

const ROW = "flex min-h-9 w-full items-center gap-2.5 rounded-lg pr-2.5 text-left text-[13px] text-foreground [@media(pointer:coarse)]:min-h-11";
const NOTE = "ml-auto shrink-0 pl-3 text-[12px] tabular-nums text-muted-foreground";

/** How far a row is set in, by its depth. */
const inset = (depth: number) => ({ paddingLeft: 10 + depth * 22 });

function FileRow({ file, depth }: { file: PageTreeFile; depth: number }) {
  const format = useFormatters();
  const Icon = fileIcon(fileTypeOf("", file.name), file.name);
  return (
    <li className={ROW} style={inset(depth)}>
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 truncate" title={file.name}>
        {file.name}
      </span>
      <span className={NOTE}>{[fileRole(file), format.bytes(file.size)].join(" · ")}</span>
    </li>
  );
}

function FolderRow({
  folder,
  depth = 0,
  note,
  startOpen = false,
}: {
  folder: PageTreeFolder;
  depth?: number;
  /** What is in it, before its size. */
  note?: string;
  startOpen?: boolean;
}) {
  const format = useFormatters();
  const [open, setOpen] = useState(startOpen);
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cn(ROW, "transition-colors hover:bg-muted focus-ring focus-visible:ring-inset")}
        style={inset(depth)}
      >
        <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className={cn("min-w-0 truncate", depth === 0 && "font-semibold")}>{folder.name}</span>
        <ChevronRight
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90",
          )}
          aria-hidden
        />
        <span className={NOTE}>{[note, format.bytes(folder.size)].filter(Boolean).join(" · ")}</span>
      </button>
      {open ? (
        <ul>
          {folder.children.map((node) =>
            node.type === "folder" ? (
              <FolderRow key={node.path} folder={node} depth={depth + 1} />
            ) : (
              <FileRow key={node.path} file={node} depth={depth + 1} />
            ),
          )}
        </ul>
      ) : null}
    </li>
  );
}

export function LivePageFiles({
  page,
  downloading,
  onDownload,
}: {
  page: LivePageVersion;
  downloading: boolean;
  onDownload: () => void;
}) {
  const { t } = useTranslation("livepages");
  const format = useFormatters();
  const uploads = uploadsTree(page);
  return (
    <div className="absolute inset-0 flex flex-col bg-background" data-testid="live-page-files">
      <div className="min-h-0 flex-1 overflow-y-auto p-2 sm:p-3">
        <ul aria-label={t("panel.files")} className="mx-auto max-w-[680px]">
          <FolderRow folder={pageTree(page)} startOpen />
          {uploads ? <FolderRow folder={uploads} note={uploadCounts(page.inputs).join(", ")} /> : null}
        </ul>
      </div>
      <div className="shrink-0 border-t border-border/70 px-3 py-2.5 sm:px-5">
        <div className="mx-auto flex max-w-[680px] flex-wrap items-center gap-x-3 gap-y-2">
          <Button
            type="button"
            onClick={onDownload}
            aria-busy={downloading || undefined}
            className="h-9 gap-2 rounded-full px-4 text-[13px] font-semibold"
          >
            {downloading ? (
              <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden />
            ) : (
              <Download className="size-4" aria-hidden />
            )}
            {t("files.downloadAll")}
          </Button>
          <p className="text-[12px] tabular-nums text-muted-foreground" data-testid="live-page-total">
            {t("files.total", { count: page.files.length + page.inputs.length, size: format.bytes(page.totalBytes) })}
          </p>
        </div>
      </div>
    </div>
  );
}
