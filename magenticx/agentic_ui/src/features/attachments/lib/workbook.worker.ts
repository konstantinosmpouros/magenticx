/**
 * The spreadsheet parser's worker: ExcelJS reads the workbook here, off the
 * main thread, so a large file never freezes the page, and the parse of an
 * untrusted file is kept apart from the app (the page can terminate it).
 * Only the plain `WorkbookModel` comes back.
 *
 * ExcelJS's browser build ("bare": no polyfills, which every supported
 * browser has natively) is imported here and nowhere else, so it ships only
 * in this worker's own file, downloaded the first time a workbook is opened.
 */
import ExcelJS from "exceljs/dist/exceljs.bare.min.js";

import { convertWorkbook } from "./workbookConvert";
import { assertZipWithinBudget } from "./zipBudget";
import type { WorkbookModel } from "./workbookModel";

export type WorkbookWorkerReply = { ok: true; workbook: WorkbookModel } | { ok: false; error: string };

type WorkerScope = {
  onmessage: ((event: MessageEvent<ArrayBuffer>) => void) | null;
  postMessage: (message: WorkbookWorkerReply) => void;
};

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
  void (async () => {
    try {
      assertZipWithinBudget(event.data);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(event.data);
      scope.postMessage({ ok: true, workbook: convertWorkbook(workbook) });
    } catch (error) {
      scope.postMessage({ ok: false, error: error instanceof Error ? error.message : "The workbook could not be read." });
    }
  })();
};
