import * as React from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { useFormatters } from "@/shared/hooks/useFormatters";
import { formatNumber } from "@/shared/lib/i18n/format";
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
function capNote(
  sheet: WorkbookModel["sheets"][number],
  t: TFunction<"attachments">,
  locale: string,
): string | undefined {
  const rowsCut = sheet.totalRows > sheet.rowCount;
  const colsCut = sheet.totalCols > MAX_SHEET_COLS;
  if (!rowsCut && !colsCut) return undefined;
  const rows = formatNumber(Math.min(sheet.rowCount, MAX_SHEET_ROWS), undefined, locale);
  const cols = formatNumber(MAX_SHEET_COLS, undefined, locale);
  if (rowsCut && colsCut) return t("preview.capNote.both", { rows, cols });
  return rowsCut ? t("preview.capNote.rows", { rows }) : t("preview.capNote.cols", { cols });
}

/**
 * An Excel workbook as a spreadsheet: the active sheet's grid, and the sheet
 * tabs with the zoom along the bottom.
 */
export function SpreadsheetPreview({ name, workbook }: SpreadsheetPreviewProps) {
  const { t } = useTranslation("attachments");
  const { locale } = useFormatters();
  const [active, setActive] = React.useState(0);
  const [zoom, setZoom] = React.useState(1);
  const sheet = workbook.sheets[Math.min(active, workbook.sheets.length - 1)];

  if (!sheet) {
    return (
      <PreviewMessage
        title={t("preview.noSheets.title")}
        description={t("preview.noSheets.description")}
      />
    );
  }

  return (
    <div className="flex h-full flex-col" aria-label={name} role="document">
      <div role="tabpanel" aria-label={sheet.name} className="relative min-h-0 flex-1">
        <SheetGrid sheet={sheet} styles={workbook.styles} zoom={zoom} note={capNote(sheet, t, locale)} />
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
