/**
 * The row at the top of the document: the outline toggle (≡), Find and,
 * while editing, undo / redo on the left (the user asked for them here, not
 * in the floating pill); on the right the mode menu — Editing, Suggesting
 * (Phase 4.6: the user's own edits become suggestions to accept or reject)
 * or Viewing (plan 44 §3). Comments on a line have
 * their marks in the text's margin, as in Claude Docs; the ones with no line
 * (resolved, or their text changed) have a button just left of the mode
 * menu (`CanvasOtherCommentsButton`, plan 44 v2). Find moved here
 * from the header, which keeps only the title, the save status, Export,
 * full screen and close. An earlier version is always read-only, so there the
 * menu is a plain "Viewing" label. The row stays at the top as the document
 * scrolls (sticky), on the panel's own background so the text slides under
 * it cleanly.
 */
import type { IconType } from "react-icons";
import { useTranslation } from "react-i18next";
import {
  PiArrowClockwise,
  PiArrowCounterClockwise,
  PiCaretDown,
  PiCheck,
  PiEye,
  PiListDashes,
  PiMagnifyingGlass,
  PiNotePencil,
  PiPencilSimpleLine,
} from "react-icons/pi";
import { useEditorRef, useEditorSelector } from "platejs/react";

import type { CanvasMode, CanvasOtherCommentsMark } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";

import { isApplePlatform, modKeyLabel } from "../../lib/shortcuts";
import { CanvasOtherCommentsButton } from "./CanvasCommentMarkers";
import { CanvasHint } from "./CanvasHint";

const pill =
  "flex h-8 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-muted-foreground [@media(pointer:coarse)]:h-11";

/** The modes; each one's label and hint are the "canvas" keys `modes.<mode>.*`. */
const MODES: { mode: CanvasMode; Icon: IconType }[] = [
  { mode: "editing", Icon: PiPencilSimpleLine },
  { mode: "suggesting", Icon: PiNotePencil },
  { mode: "viewing", Icon: PiEye },
];

export function CanvasDocBar({
  showOutlineButton,
  outlineOpen,
  onToggleOutline,
  findOpen,
  onToggleFind,
  mode,
  canEdit,
  onModeChange,
  showUndoRedo,
  others = null,
}: {
  showOutlineButton: boolean;
  outlineOpen: boolean;
  onToggleOutline: () => void;
  findOpen: boolean;
  onToggleFind: () => void;
  mode: CanvasMode;
  /** False on an earlier version: those are read-only. */
  canEdit: boolean;
  onModeChange: (mode: CanvasMode) => void;
  /** While editing or suggesting: undo / redo beside the outline button. */
  showUndoRedo: boolean;
  /** The comments with no line (resolved, detached); null or none: no button. */
  others?: CanvasOtherCommentsMark | null;
}) {
  const { t } = useTranslation("canvas");
  const current = MODES.find((item) => item.mode === mode) ?? MODES[2];
  const currentLabel = t(`modes.${current.mode}.label`);

  return (
    <div className="sticky top-0 z-20 flex h-12 items-center gap-1 bg-background px-3 sm:px-4">
      {showOutlineButton ? (
        <CanvasHint label={outlineOpen ? t("outline.hide") : t("outline.title")}>
          <button
            type="button"
            aria-label={t("outline.title")}
            aria-pressed={outlineOpen}
            onClick={onToggleOutline}
            className={cn(
              pill,
              "w-8 justify-center px-0 transition-colors duration-150 hover:bg-muted hover:text-foreground focus-ring [@media(pointer:coarse)]:w-11",
              outlineOpen && "bg-muted text-foreground",
            )}
          >
            <PiListDashes className="size-[18px] shrink-0" />
          </button>
        </CanvasHint>
      ) : null}
      <CanvasHint label={findOpen ? t("find.close") : t("find.label")} keys={`${modKeyLabel()}F`}>
        <button
          type="button"
          aria-label={t("find.label")}
          aria-pressed={findOpen}
          onClick={onToggleFind}
          className={cn(
            pill,
            "w-8 justify-center px-0 transition-colors duration-150 hover:bg-muted hover:text-foreground focus-ring [@media(pointer:coarse)]:w-11",
            findOpen && "bg-muted text-foreground",
          )}
        >
          <PiMagnifyingGlass className="size-[18px] shrink-0" />
        </button>
      </CanvasHint>
      {showUndoRedo ? <UndoRedo /> : null}

      <span className="ml-auto" />
      <CanvasOtherCommentsButton others={others} />

      {canEdit ? (
        <DropdownMenu>
          <CanvasHint label={t("modes.change")}>
            <DropdownMenuTrigger
              aria-label={t("modes.trigger", { mode: currentLabel })}
              className={cn(
                pill,
                "transition-colors duration-150 hover:bg-muted hover:text-foreground focus-ring data-[state=open]:bg-muted data-[state=open]:text-foreground",
                mode !== "viewing" && "text-foreground",
              )}
            >
              <current.Icon className="size-4" aria-hidden="true" />
              {currentLabel}
              <PiCaretDown className="size-3" aria-hidden="true" />
            </DropdownMenuTrigger>
          </CanvasHint>
          <DropdownMenuContent align="end" className="w-60">
            {MODES.map(({ mode: value, Icon }) => (
              <DropdownMenuItem
                key={value}
                onSelect={() => onModeChange(value)}
                className="items-start gap-2.5 py-2"
              >
                <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium text-foreground">{t(`modes.${value}.label`)}</span>
                  <span className="text-xs text-muted-foreground">{t(`modes.${value}.hint`)}</span>
                </span>
                {value === mode ? (
                  <PiCheck className="mt-0.5 size-4 shrink-0 text-primary" aria-label={t("current")} />
                ) : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span className={pill} title={t("modes.readOnly")}>
          <PiEye className="size-4" aria-hidden="true" />
          {t("modes.viewing.label")}
        </span>
      )}
    </div>
  );
}

const historyButton = cn(
  pill,
  "w-8 justify-center px-0 transition-colors duration-150 [touch-action:manipulation] hover:bg-muted hover:text-foreground focus-ring disabled:pointer-events-none disabled:opacity-35 [@media(pointer:coarse)]:w-11",
);

/** Undo / redo of the editor's history (Ctrl/Cmd+Z and redo also work from the keyboard). */
function UndoRedo() {
  const { t } = useTranslation("canvas");
  const editor = useEditorRef();
  const canUndo = useEditorSelector((ed) => ed.history.undos.length > 0, []);
  const canRedo = useEditorSelector((ed) => ed.history.redos.length > 0, []);
  const mod = modKeyLabel();
  const items = [
    {
      label: t("history.undo"),
      keys: `${mod}Z`,
      Icon: PiArrowCounterClockwise,
      enabled: canUndo,
      run: () => editor.undo(),
    },
    {
      label: t("history.redo"),
      keys: isApplePlatform() ? "⇧⌘Z" : "Ctrl+Y",
      Icon: PiArrowClockwise,
      enabled: canRedo,
      run: () => editor.redo(),
    },
  ];
  return (
    <>
      {items.map(({ label, keys, Icon, enabled, run }) => (
        <CanvasHint key={label} label={label} keys={keys}>
          <button
            type="button"
            aria-label={label}
            disabled={!enabled}
            // Keep the editor's focus and caret.
            onMouseDown={(event) => event.preventDefault()}
            onClick={run}
            className={historyButton}
          >
            <Icon className="size-[18px] shrink-0" />
          </button>
        </CanvasHint>
      ))}
    </>
  );
}
