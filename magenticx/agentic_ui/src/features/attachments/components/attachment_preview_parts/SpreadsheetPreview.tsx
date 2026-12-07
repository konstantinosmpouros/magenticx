import * as React from "react";

import { stepSheetZoom } from "@/features/attachments/lib/sheetZoom";
import { MAX_SHEET_COLS, MAX_SHEET_ROWS, type WorkbookModel } from "@/features/attachments/lib/workbookModel";
import { PreviewMessage } from "./PreviewChrome";
import { SheetGrid } from "./SheetGrid";
import { SheetTabsBar } from "./SheetTabsBar";

type SpreadsheetPreviewProps = {
  name: string;
  workbook: WorkbookModel;
};

/** What the preview's caps left out of a sheet, worded for the note under it. */
function capNote(sheet: WorkbookModel["sheets"][number]): string | undefined {
  const rowsCut = sheet.totalRows > sheet.rowCount;
  const colsCut = sheet.totalCols > MAX_SHEET_COLS;
  if (!rowsCut && !colsCut) return undefined;
  const parts = [
    rowsCut ? `the first ${Math.min(sheet.rowCount, MAX_SHEET_ROWS).toLocaleString("en-US")} rows` : "",
    colsCut ? `the first ${MAX_SHEET_COLS.toLocaleString("en-US")} columns` : "",
  ].filter(Boolean);
  return `Showing ${parts.join(" and ")} — download the file for the rest.`;
}

/**
 * An Excel workbook as a spreadsheet: the active sheet's grid, and the sheet
 * tabs with the zoom along the bottom.
 */
export function SpreadsheetPreview({ name, workbook }: SpreadsheetPreviewProps) {
  const [active, setActive] = React.useState(0);
  const [zoom, setZoom] = React.useState(1);
  const sheet = workbook.sheets[Math.min(active, workbook.sheets.length - 1)];

  if (!sheet) {
    return <PreviewMessage title="Nothing to show" description="This workbook has no visible sheets." />;
  }

  return (
    <div className="flex h-full flex-col" aria-label={name} role="document">
      <div role="tabpanel" aria-label={sheet.name} className="relative min-h-0 flex-1">
        <SheetGrid sheet={sheet} styles={workbook.styles} zoom={zoom} note={capNote(sheet)} />
      </div>
      <SheetTabsBar
        sheets={workbook.sheets.map((s) => s.name)}
        active={active}
        onSelect={setActive}
        zoom={zoom}
        onZoom={(direction) => setZoom((current) => stepSheetZoom(current, direction))}
      />
    </div>
  );
}
