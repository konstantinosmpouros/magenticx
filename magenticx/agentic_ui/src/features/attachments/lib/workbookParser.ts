/**
 * Opens a spreadsheet for the preview: its bytes go to a fresh parser worker
 * (ExcelJS, see `workbook.worker.ts`) and its model comes back. The worker is
 * created per file and terminated when the parse ends, is cancelled, or runs
 * past its time limit — a hostile or simply huge file costs a worker, never
 * the page.
 */
import type { WorkbookModel } from "./workbookModel";
import type { WorkbookWorkerReply } from "./workbook.worker";

/** How long a parse may take before the preview gives up on it. */
const PARSE_TIMEOUT_MS = 45_000;

/** Parses `data` (an .xlsx / .xlsm) off the main thread; rejects on any failure. */
export function parseWorkbook(data: Blob, signal?: AbortSignal): Promise<WorkbookModel> {
  return new Promise<WorkbookModel>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Preview closed."));
      return;
    }
    let worker: Worker | null = null;
    let timer = 0;
    const finish = (settle: () => void) => {
      window.clearTimeout(timer);
      worker?.terminate();
      worker = null;
      signal?.removeEventListener("abort", onAbort);
      settle();
    };
    const onAbort = () => finish(() => reject(new Error("Preview closed.")));
    signal?.addEventListener("abort", onAbort);

    data.arrayBuffer().then(
      (buffer) => {
        if (signal?.aborted) return;
        try {
          worker = new Worker(new URL("./workbook.worker.ts", import.meta.url), {
            type: "module",
            name: "workbook-parser",
          });
        } catch (error) {
          finish(() => reject(error instanceof Error ? error : new Error("The parser could not start.")));
          return;
        }
        timer = window.setTimeout(
          () => finish(() => reject(new Error("The workbook took too long to open."))),
          PARSE_TIMEOUT_MS,
        );
        worker.onmessage = (event: MessageEvent<WorkbookWorkerReply>) => {
          const reply = event.data;
          finish(() => (reply.ok ? resolve(reply.workbook) : reject(new Error(reply.error))));
        };
        worker.onerror = () => finish(() => reject(new Error("The workbook could not be read.")));
        // Transferred, not copied: the page lets go of the bytes.
        worker.postMessage(buffer, [buffer]);
      },
      (error: unknown) => finish(() => reject(error instanceof Error ? error : new Error("Read failed."))),
    );
  });
}
