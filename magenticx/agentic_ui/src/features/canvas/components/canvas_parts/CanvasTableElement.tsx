/**
 * A table in the canvas editor: the document's table (`shared/ui/plate/
 * table-node`) with a floating toolbar while the caret is in it (plan 44,
 * Phase 4.2): insert a row above / below, a column left / right, delete the
 * row, the column, or the whole table.
 *
 * The toolbar is Plate's registry `table-node` floating toolbar (a popover
 * anchored on the table, open while the table holds the selection, the same
 * table transforms), adapted: no cell colours, borders, merge or split — a
 * markdown table cannot store them — and buttons a finger can hit on a
 * phone, Phosphor icons like the canvas's other bars (a delete button turns
 * the destructive colour on hover). It lives in the canvas feature, not in
 * `shared/ui`, because its commands (`lib/blockCommands.ts`) are the canvas's.
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TTableElement } from "platejs";
import {
  PiColumns,
  PiColumnsPlusLeft,
  PiColumnsPlusRight,
  PiRows,
  PiRowsPlusBottom,
  PiRowsPlusTop,
  PiTrash,
} from "react-icons/pi";
import {
  useEditorRef,
  useEditorSelector,
  useReadOnly,
  useSelected,
  type PlateElementProps,
} from "platejs/react";

import { Popover, PopoverAnchor, PopoverContent } from "@/shared/ui/popover";
import { TableElement } from "@/shared/ui/plate/table-node";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

import { isSelectingBlocks, tableAction, type CanvasTableAction } from "../../lib/blockCommands";
import { rememberSelection, restoreSelection } from "../../lib/selectionMemory";

const button =
  "flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 motion-reduce:transition-none hover:bg-muted hover:text-foreground focus-ring [@media(pointer:coarse)]:size-11 [&_svg]:size-4";

function TableButton({
  action,
  label,
  destructive,
  children,
}: {
  action: CanvasTableAction;
  label: string;
  destructive?: boolean;
  children: ReactNode;
}) {
  const editor = useEditorRef();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          // Keep the caret in its cell (see lib/selectionMemory.ts).
          onPointerDown={(event) => {
            rememberSelection(editor);
            event.preventDefault();
          }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            restoreSelection(editor);
            tableAction(editor, action);
          }}
          className={
            destructive ? `${button} hover:bg-destructive/10 hover:text-destructive` : button
          }
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-xs">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

const Group = ({ label, children }: { label: string; children: ReactNode }) => (
  <div role="group" aria-label={label} className="flex items-center gap-0.5">
    <span className="px-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/80 max-sm:sr-only">
      {label}
    </span>
    {children}
  </div>
);

const Divider = () => <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-border" />;

export function CanvasTableToolbar() {
  const { t } = useTranslation("canvas");
  return (
    <div
      role="toolbar"
      aria-label={t("table.label")}
      className="flex max-w-[calc(100vw-1.5rem)] items-center overflow-x-auto p-1 [scrollbar-width:none] [touch-action:manipulation] [&::-webkit-scrollbar]:hidden"
    >
      <Group label={t("table.row")}>
        <TableButton action="rowAbove" label={t("table.rowAbove")}>
          <PiRowsPlusTop />
        </TableButton>
        <TableButton action="rowBelow" label={t("table.rowBelow")}>
          <PiRowsPlusBottom />
        </TableButton>
        <TableButton action="deleteRow" label={t("table.deleteRow")} destructive>
          <PiRows />
        </TableButton>
      </Group>
      <Divider />
      <Group label={t("table.column")}>
        <TableButton action="colLeft" label={t("table.colLeft")}>
          <PiColumnsPlusLeft />
        </TableButton>
        <TableButton action="colRight" label={t("table.colRight")}>
          <PiColumnsPlusRight />
        </TableButton>
        <TableButton action="deleteCol" label={t("table.deleteCol")} destructive>
          <PiColumns />
        </TableButton>
      </Group>
      <Divider />
      <TableButton action="deleteTable" label={t("table.deleteTable")} destructive>
        <PiTrash />
      </TableButton>
    </div>
  );
}

export function CanvasTableElement(props: PlateElementProps<TTableElement>) {
  const readOnly = useReadOnly();
  const selected = useSelected();
  const selectingBlocks = useEditorSelector((ed) => isSelectingBlocks(ed), []);
  const open = !readOnly && selected && !selectingBlocks;

  return (
    <Popover open={open} modal={false}>
      <PopoverAnchor asChild>
        <div>
          <TableElement {...props} />
        </div>
      </PopoverAnchor>
      {open ? (
        <PopoverContent
          side="top"
          align="start"
          sideOffset={4}
          contentEditable={false}
          // The caret stays in the cell: the toolbar never takes focus.
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          // A one-row floating toolbar: a pill, like the canvas's other floating bars.
          className="w-auto rounded-full border-border/70 bg-background/95 shadow-lg shadow-foreground/5 backdrop-blur-md print:hidden"
        >
          <CanvasTableToolbar />
        </PopoverContent>
      ) : null}
    </Popover>
  );
}
