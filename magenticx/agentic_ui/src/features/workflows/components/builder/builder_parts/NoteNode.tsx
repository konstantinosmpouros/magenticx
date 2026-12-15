import * as React from "react";
import { NodeResizeControl, ResizeControlVariant, type Node, type NodeProps } from "@xyflow/react";
import { StickyNote, Trash2 } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import type { WorkflowNoteCardData } from "@/shared/lib/types";
import { MAX_NOTE_CHARS, NOTE_WIDTH } from "@/features/workflows/lib/builder/consts";
import type { NOTE_NODE_TYPE } from "@/features/workflows/lib/nodeCard";
import { useTranslation } from "react-i18next";

/**
 * A sticky note on the builder's canvas (plan 50 R3), the preview's
 * `NoteCard` ported: markdown for whoever edits the workflow next, never
 * connected to anything. Double-click (or Enter, or Edit in its menu) edits it
 * in place; Esc or a click elsewhere keeps the text. Its right edge resizes it
 * (React Flow's `NodeResizeControl`, width only); × deletes it. Collapsed
 * (Collapse notes) it is one line. On a phone it is read only.
 */
export function NoteNode({ data, selected }: NodeProps<Node<WorkflowNoteCardData, typeof NOTE_NODE_TYPE>>) {
  const { t } = useTranslation("workflows");
  const { noteId, text, collapsed, readOnly, editing, onText, onWidth, onDelete, onEditingChange } = data;
  const [draft, setDraft] = React.useState(text);
  const area = React.useRef<HTMLTextAreaElement>(null);

  React.useEffect(() => {
    if (!editing) return;
    setDraft(text);
    const timer = window.setTimeout(() => {
      area.current?.focus({ preventScroll: true });
      area.current?.select();
    }, 30);
    return () => window.clearTimeout(timer);
    // Only when editing starts: the text it opens with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const finish = () => {
    if (draft !== text) onText(noteId, draft);
    onEditingChange(null);
  };
  const firstLine = text.split("\n").find((line) => line.trim()) ?? "";

  return (
    <div
      className={cn(
        "wf-note group/note relative h-full w-full rounded-2xl border p-3 pt-2.5 text-[12.5px] leading-5",
        selected && "is-selected",
        collapsed && !editing && "py-2",
      )}
      data-testid={`workflow-note-${noteId}`}
      onDoubleClick={(event) => {
        if (readOnly || editing) return;
        event.stopPropagation();
        onEditingChange(noteId);
      }}
      onKeyDown={(event) => {
        if (editing || readOnly || event.key !== "Enter") return;
        event.preventDefault();
        onEditingChange(noteId);
      }}
    >
      {readOnly ? null : (
        <NodeResizeControl
          variant={ResizeControlVariant.Line}
          position="right"
          minWidth={NOTE_WIDTH.min}
          maxWidth={NOTE_WIDTH.max}
          className="wf-note-resize"
          onResizeEnd={(_event, params) => onWidth(noteId, Math.round(params.width))}
        />
      )}
      <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] opacity-70">
        <StickyNote className="h-3 w-3" aria-hidden />
        {t("canvasMenu.note")}
        {readOnly ? null : (
          <button
            type="button"
            className="nodrag nopan ml-auto flex h-5 w-5 items-center justify-center rounded-md opacity-0 transition-opacity hover:bg-[hsl(var(--warning)/0.18)] focus-visible:opacity-100 group-hover/note:opacity-100 [@media(pointer:coarse)]:opacity-100 relative after:absolute after:-inset-2 after:content-['']"
            aria-label={t("note.delete")}
            onClick={(event) => {
              event.stopPropagation();
              onDelete(noteId);
            }}
          >
            <Trash2 className="h-3 w-3" aria-hidden />
          </button>
        )}
      </div>
      {editing ? (
        <textarea
          ref={area}
          value={draft}
          maxLength={MAX_NOTE_CHARS}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={finish}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) {
              event.preventDefault();
              finish();
            }
          }}
          aria-label={t("note.text")}
          rows={Math.min(12, Math.max(3, draft.split("\n").length + 1))}
          className="nodrag nopan nowheel block w-full resize-none rounded-lg border border-[hsl(var(--warning)/0.35)] bg-background/70 px-2 py-1.5 font-sans text-[12.5px] leading-5 text-foreground outline-none focus:border-[hsl(var(--warning)/0.7)]"
        />
      ) : collapsed ? (
        <p className="truncate">{firstLine.replace(/[#*_`>]/g, "").trim() || t("note.empty")}</p>
      ) : text.trim() ? (
        <div className="[&_.prose]:text-[12.5px] [&_.prose]:leading-5 [&_.prose]:text-foreground [&_p]:my-0">
          <MarkdownRenderer content={text} />
        </div>
      ) : (
        <p className="italic opacity-60">{readOnly ? t("note.empty") : t("note.prompt")}</p>
      )}
    </div>
  );
}
