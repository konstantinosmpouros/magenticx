/** Reporting a bug in the product (docs/flows/problem-reports.md). */
import { requestJson, requestRaw } from "../http";
import { ProblemReportCreatedSchema } from "../schemas";
import type { ProblemReportPayload } from "../types/problems";
import { PROBLEMS_BASE_PATH } from "./paths";

const UI_VERSION = /^[\w.-]{1,40}$/;

/** The release this UI was built from ("v2.3.4", "dev" on a laptop), or null when it can't be read. */
export async function getUiVersion(): Promise<string | null> {
  try {
    const text = (await (await requestRaw("/version.txt", { accept: "text/plain", emitOn401: false })).text()).trim();
    return UI_VERSION.test(text) ? text : null;
  } catch {
    return null;
  }
}

/** Send a report; returns its id. A 429 carries how long to wait (`retryAfterSeconds`). */
export async function reportProblem(userId: string, report: ProblemReportPayload): Promise<string> {
  const created = await requestJson(`${PROBLEMS_BASE_PATH}/${encodeURIComponent(userId)}`, {
    method: "POST",
    csrf: true,
    captureRetryAfter: true,
    body: { ...report, source: "web" },
    schema: ProblemReportCreatedSchema,
  });
  return created.id;
}
