/**
 * A code block in the canvas. A Mermaid block shows the diagram it describes;
 * every other one is the plain code block of `shared/ui/plate/block-nodes`.
 *
 * The document still holds the code and only the code: the drawing is worked
 * out from it on screen and never becomes part of the editor's value, so
 * drawing a diagram, or opening its code, changes nothing to save.
 *
 * Reading shows the diagram alone. While editing, a button on it opens the code
 * above the diagram, which follows what is typed. The code also shows, whatever
 * the mode, when it has something to show that the drawing cannot: it does not
 * parse, it carries suggestions to decide, or Find matches words in it. And the
 * caret never sits in code nobody sees: arriving there (the arrow keys, undo)
 * opens the code until it leaves.
 *
 * Closed code stays in the page, shrunk to nothing at the top of the block
 * rather than `display: none`: Slate maps its selection onto it, and a comment
 * on the code finds its line there, so the comment's mark sits beside the
 * diagram.
 *
 * Written for the canvas: Plate's own Mermaid block is a separate void node
 * with its code in a property, which Markdown fences would have to be turned
 * into and back.
 */
import { useMemo, useState } from "react";
import { FindReplacePlugin } from "@platejs/find-replace";
import type { Point, TElement } from "platejs";
import {
  PlateElement,
  useEditorRef,
  useEditorSelector,
  usePluginOption,
  useReadOnly,
  type PlateElementProps,
} from "platejs/react";
import { PiCode, PiX } from "react-icons/pi";
import { useTranslation } from "react-i18next";

import { useMermaidDiagram } from "@/shared/hooks/useMermaidDiagram";
import { cn } from "@/shared/lib/utils";
import { DiagramFigure, DiagramNote, DiagramPlaceholder } from "@/shared/ui/mermaid-diagram";
import { CodeBlockElement } from "@/shared/ui/plate/block-nodes";

import { isDiagramBlock } from "../../lib/diagramBlock";
import { codeBlockText } from "../../lib/suggestions";
import { CanvasHint } from "./CanvasHint";

/** The open code: the look of the other code blocks. */
const OPEN_CODE =
  "overflow-x-auto rounded-lg border border-border bg-muted/60 px-4 py-3 text-[13.5px] leading-relaxed text-foreground";
/** The closed code: in the page for Slate and the comment marks, not for the eye or the pointer. */
const CLOSED_CODE =
  "pointer-events-none absolute inset-x-0 top-0 max-h-full select-none overflow-hidden text-[1px] leading-[1px] opacity-0";

export function CanvasCodeBlockElement(props: PlateElementProps) {
  return isDiagramBlock(props.element) ? (
    <DiagramBlock {...props} />
  ) : (
    <CodeBlockElement {...props} />
  );
}

function DiagramBlock(props: PlateElementProps) {
  const { element } = props;
  const { t } = useTranslation("canvas");
  const editor = useEditorRef();
  const readOnly = useReadOnly();
  const { code, suggested } = useMemo(() => codeBlockText(element), [element]);
  const drawing = useMermaidDiagram(code);

  /** The user opened the code with the button; it stays open until they close it. */
  const [opened, setOpened] = useState(false);
  const caretInside = useEditorSelector(
    (ed) => {
      const { selection } = ed;
      if (!selection) return false;
      const inside = (point: Point) =>
        Boolean(ed.api.above({ at: point, match: (node) => isSameBlock(node as TElement, element) }));
      return inside(selection.anchor) || inside(selection.focus);
    },
    [element],
  );

  const query = (usePluginOption(FindReplacePlugin, "search") ?? "").trim().toLowerCase();
  const found = query !== "" && code.toLowerCase().includes(query);

  // Code that has to be seen: there is nothing to close it to, so no button.
  const forced = suggested || found || drawing.status === "failed" || drawing.status === "empty";
  const editing = !readOnly && (opened || caretInside);
  const codeShown = forced || editing;
  const canToggle = !readOnly && !forced;

  const toggle = () => {
    if (editing) {
      setOpened(false);
      // The caret must not stay in the code as it closes.
      if (caretInside) editor.tf.deselectDOM();
      return;
    }
    setOpened(true);
    const path = editor.api.findPath(element);
    // Two steps: the block selection plugin's `focus` ignores where to focus.
    if (path) editor.tf.select(path, { edge: "start" });
    editor.tf.focus();
  };
  const label = editing ? t("diagram.closeCode") : t("diagram.editCode");

  return (
    <PlateElement {...props} className="relative my-3">
      <pre
        data-canvas-diagram-code={codeShown ? "open" : "closed"}
        aria-hidden={codeShown ? undefined : true}
        className={cn(
          "m-0 whitespace-pre font-mono",
          codeShown ? OPEN_CODE : CLOSED_CODE,
          // Room for the button over the end of the first line.
          codeShown && canToggle && "pr-14",
        )}
      >
        <code>{props.children}</code>
      </pre>
      <div contentEditable={false} className={cn("select-none", codeShown && "mt-2")}>
        {drawing.status === "drawn" ? <DiagramFigure svg={drawing.svg} code={code} /> : null}
        {drawing.status === "drawing" ? <DiagramPlaceholder /> : null}
        {drawing.status === "failed" ? <DiagramNote /> : null}
        {canToggle ? (
          <CanvasHint label={label} side="left">
            <button
              type="button"
              aria-label={label}
              aria-expanded={editing}
              onClick={toggle}
              className={cn(
                "absolute right-2 top-2 z-10 flex size-8 items-center justify-center rounded-md border border-border/70 bg-background/90 text-muted-foreground",
                "transition-colors duration-150 hover:bg-muted hover:text-foreground focus-ring motion-reduce:transition-none",
                "[@media(pointer:coarse)]:size-11 [&_svg]:size-4",
              )}
            >
              {editing ? <PiX aria-hidden="true" /> : <PiCode aria-hidden="true" />}
            </button>
          </CanvasHint>
        ) : null}
      </div>
    </PlateElement>
  );
}

/** The same block, before or after an edit made a new object of it. */
const isSameBlock = (node: TElement, element: TElement): boolean =>
  node === element || (node.id !== undefined && node.id === element.id);
