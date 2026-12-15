/**
 * Agent catalog, per-agent tool toggles, and user-authored agent CRUD.
 */
import type {
  Agent,
  AgentTrialStartBody,
  AgentTrialStartRequest,
  AgentVersionDetail,
  AgentVersionSummary,
  CustomAgentDetail,
  CustomAgentImportResult,
  CustomAgentValidation,
  CustomAgentWritePayload,
  InferenceStartResponse,
  MyAgent,
} from "../types";
import { requestJson, requestRaw, requestVoid } from "../http";
import { clientClock } from "../clientClock";
import { PROXY_LIMIT_MB } from "../uploadGuards";
import { getFilenameFromDisposition, triggerBrowserDownload } from "../download";
import {
  AgentToolsResponseSchema,
  AgentVersionDetailSchema,
  AgentVersionListSchema,
  CustomAgentDetailSchema,
  CustomAgentImportResultSchema,
  CustomAgentSummarySchema,
  CustomAgentValidationSchema,
  RenderedAgentYamlSchema,
  WireObjectArraySchema,
  WireObjectSchema,
} from "../schemas";
import { transformAgent } from "../consts";
import { AGENTS_BASE_PATH, CATALOG_BASE_PATH } from "./paths";
import { toInferenceStartResponse } from "./inference";
import { i18n } from "../i18n";

// Fetch agents from backend via nginx proxy. The wire shape is validated as an
// array of objects; each row is coerced into the app `Agent` by the shared
// transform (icon name → the Lucide component, snake/camel `is_active`
// reconciled) — the same one the custom-agent calls below use.
export async function getAgents(): Promise<Agent[]> {
  const data = await requestJson(`${CATALOG_BASE_PATH}/agents`, {
    schema: WireObjectArraySchema,
    fallbackMessage: i18n.t("common:errors.api.failedFetchAgents"),
  });
  return data.map((agent) => transformAgent(agent));
}

// ---------------------------------------------------------------------------
// Per-agent tools (an agent's page). Two kinds of row: prebuilt tools, whose
// approval alone is configurable, and MCP tools, configurable on both axes.
// Proxied to the agents service by the bridge; both mutations are
// CSRF-protected and return refreshed rows.
// ---------------------------------------------------------------------------
export async function getAgentTools(userId: string, agentId: string) {
  const url = `${AGENTS_BASE_PATH}/${encodeURIComponent(userId)}/${encodeURIComponent(agentId)}/tools`;
  return requestJson(url, {
    schema: AgentToolsResponseSchema,
    fallbackMessage: i18n.t("common:errors.api.failedFetchAgentTools"),
  });
}

export async function setAgentToolEnabled(
  userId: string,
  agentId: string,
  toolKey: string,
  enabled: boolean,
) {
  const url = `${AGENTS_BASE_PATH}/${encodeURIComponent(userId)}/${encodeURIComponent(agentId)}/tools/enabled`;
  return requestJson(url, {
    method: "POST",
    csrf: true,
    body: { toolKey, enabled },
    schema: AgentToolsResponseSchema,
    fallbackMessage: i18n.t("common:errors.api.failedUpdateTool"),
  });
}

/**
 * Switch several tools on or off in one request — the Tools tab's "Turn all
 * on/off" for one MCP server. All or nothing on the server: a built-in or an
 * unknown key refuses the whole batch.
 */
export async function setAgentToolsEnabled(
  userId: string,
  agentId: string,
  toolKeys: string[],
  enabled: boolean,
) {
  const url = `${AGENTS_BASE_PATH}/${encodeURIComponent(userId)}/${encodeURIComponent(agentId)}/tools/enabled`;
  return requestJson(url, {
    method: "PUT",
    csrf: true,
    body: { toolKeys, enabled },
    schema: AgentToolsResponseSchema,
    fallbackMessage: i18n.t("common:errors.api.failedUpdateTools"),
  });
}

export async function setAgentToolApproval(
  userId: string,
  agentId: string,
  toolKey: string,
  approval: boolean,
) {
  const url = `${AGENTS_BASE_PATH}/${encodeURIComponent(userId)}/${encodeURIComponent(agentId)}/tools/approval`;
  return requestJson(url, {
    method: "POST",
    csrf: true,
    body: { toolKey, approval },
    schema: AgentToolsResponseSchema,
    fallbackMessage: i18n.t("common:errors.api.failedUpdateApproval"),
  });
}

// Every approval choice at once — the builder's save, after the agent itself.
// `null` clears a stored choice so the tool follows the agent's default again.
// All or nothing on the bridge; returns the refreshed rows.
export async function setAgentToolApprovals(
  userId: string,
  agentId: string,
  approvals: Record<string, boolean | null>,
) {
  const url = `${AGENTS_BASE_PATH}/${encodeURIComponent(userId)}/${encodeURIComponent(agentId)}/tools/approvals`;
  return requestJson(url, {
    method: "PUT",
    csrf: true,
    body: { approvals },
    schema: AgentToolsResponseSchema,
    fallbackMessage: i18n.t("common:errors.api.failedSaveApprovalChoices"),
  });
}

// ---------------------------------------------------------------------------
// User-authored agents (the agent builder)
// ---------------------------------------------------------------------------
const customAgentsUrl = (userId: string, agentId?: string) =>
  `${AGENTS_BASE_PATH}/${encodeURIComponent(userId)}/custom` +
  (agentId ? `/${encodeURIComponent(agentId)}` : "");

// The agents this user authored, in the catalog's shape. `summary` asks the
// bridge to add each one's model and tool/skill/sub-agent counts (one call for
// the whole list, read from the agents service's own summary) — what the
// gallery's cards show. Without it, or from a bridge that predates it, those
// fields come back null and the cards leave them out.
export async function getMyAgents(
  userId: string,
  { summary = false }: { summary?: boolean } = {},
): Promise<MyAgent[]> {
  const url = customAgentsUrl(userId) + (summary ? "?include=summary" : "");
  const data = await requestJson(url, {
    schema: WireObjectArraySchema,
    fallbackMessage: i18n.t("common:errors.api.failedLoadAgents"),
  });
  return data.map((row) => ({
    // Every row here is the user's own, whether or not the bridge says so.
    ...transformAgent(row),
    kind: "custom" as const,
    ...CustomAgentSummarySchema.parse(row),
  }));
}

// One owned agent's full definition, for the edit view.
export async function getMyAgentDetail(
  userId: string,
  agentId: string,
): Promise<CustomAgentDetail> {
  return requestJson(customAgentsUrl(userId, agentId), {
    schema: CustomAgentDetailSchema,
    fallbackMessage: i18n.t("common:errors.api.failedLoadAgentDefinition"),
  });
}

// Dry run: report every problem with a definition without writing anything.
export async function validateMyAgent(
  userId: string,
  payload: CustomAgentWritePayload,
): Promise<CustomAgentValidation> {
  return requestJson(`${customAgentsUrl(userId)}/validate`, {
    method: "POST",
    csrf: true,
    body: payload,
    schema: CustomAgentValidationSchema,
    fallbackMessage: i18n.t("common:errors.api.failedValidateAgent"),
  });
}

// A draft as agent.yaml text — the builder's YAML view, saved or not.
export async function renderMyAgentYaml(
  userId: string,
  payload: CustomAgentWritePayload,
): Promise<string> {
  const data = await requestJson(`${customAgentsUrl(userId)}/render`, {
    method: "POST",
    csrf: true,
    body: payload,
    schema: RenderedAgentYamlSchema,
    fallbackMessage: i18n.t("common:errors.api.failedShowAgentAsYaml"),
  });
  return data.yaml;
}

// Check an agent.yaml without saving it: pasted text, or files — `agent.yaml`
// with its `.md`/`.txt` prompts, or one `.zip` of the folder (unpacked by the
// bridge). The answer carries the parsed spec whenever the YAML parsed, valid
// or not, so the builder can open it to fix. `replacing` is the id of the
// user's agent the YAML is to replace: it is then checked as an update of it
// (a YAML without `slug:` keeps that agent's slug; another slug is an issue).
export async function importMyAgent(
  userId: string,
  { yaml, files = [], replacing }: { yaml?: string; files?: File[]; replacing?: string },
): Promise<CustomAgentImportResult> {
  const form = new FormData();
  if (yaml !== undefined) form.append("yaml", yaml);
  if (replacing) form.append("replacing", replacing);
  for (const file of files) form.append("files", file, file.name);
  return requestJson(`${customAgentsUrl(userId)}/import`, {
    method: "POST",
    csrf: true,
    body: form,
    schema: CustomAgentImportResultSchema,
    errorMessages: {
      413: i18n.t("common:errors.api.theseFilesAreTooLarge", { proxyLimitMb: PROXY_LIMIT_MB }),
      429: i18n.t("common:errors.api.tooManyImportsShortTime"),
    },
    fallbackMessage: i18n.t("common:errors.api.failedCheckAgentFile"),
  });
}

export async function createMyAgent(
  userId: string,
  payload: CustomAgentWritePayload,
): Promise<Agent> {
  const data = await requestJson(customAgentsUrl(userId), {
    method: "POST",
    csrf: true,
    body: payload,
    schema: WireObjectSchema,
    errorMessages: {
      413: i18n.t("common:errors.api.agentDefinitionTooLargeServer", { proxyLimitMb: PROXY_LIMIT_MB }),
    },
    fallbackMessage: i18n.t("common:errors.api.failedCreateAgent"),
  });
  return transformAgent(data);
}

export async function updateMyAgent(
  userId: string,
  agentId: string,
  payload: CustomAgentWritePayload,
): Promise<Agent> {
  const data = await requestJson(customAgentsUrl(userId, agentId), {
    method: "PUT",
    csrf: true,
    body: payload,
    schema: WireObjectSchema,
    fallbackMessage: i18n.t("common:errors.api.failedUpdateAgent"),
  });
  return transformAgent(data);
}

// ---------------------------------------------------------------------------
// "Try it" (plan 40): chat with the builder's uncommitted draft. A message
// starts a run on a private, ephemeral trial conversation; the answer is the
// same as an inference start's, so the run is followed with the ordinary run
// stream, resume and cancel. A 422 carries `{message, errors, issues}` (the
// draft does not validate) on the thrown ApiError's `detailObject`, as a
// create or update does.
// ---------------------------------------------------------------------------
export async function startAgentTrial(
  userId: string,
  body: AgentTrialStartRequest,
): Promise<InferenceStartResponse> {
  // The browser's time zone and locale ride every trial message, as on a chat start.
  const wireBody: AgentTrialStartBody = { ...body, ...clientClock() };
  const data = await requestJson(`${customAgentsUrl(userId)}/try`, {
    method: "POST",
    csrf: true,
    body: wireBody,
    schema: WireObjectSchema,
    errorMessages: {
      413: i18n.t("common:errors.api.agentDefinitionTooLargeServer", { proxyLimitMb: PROXY_LIMIT_MB }),
      429: i18n.t("common:errors.api.tooManyMessagesShortTime"),
    },
    fallbackMessage: i18n.t("common:errors.api.failedTryAgent"),
  });
  return toInferenceStartResponse(data);
}

// Reset, or leaving the builder: the trial conversation is deleted, with its
// checkpoints and files.
export async function resetAgentTrial(userId: string, conversationId: string): Promise<void> {
  return requestVoid(`${customAgentsUrl(userId)}/try/${encodeURIComponent(conversationId)}`, {
    method: "DELETE",
    csrf: true,
    fallbackMessage: i18n.t("common:errors.api.failedClearTrialChat"),
  });
}

// ---------------------------------------------------------------------------
// An owned agent's version history: every save keeps a copy (the newest 20).
// The first row of the list is the agent as it is now. Restoring an older
// version saves it as a new one, so the current version stays in history.
// ---------------------------------------------------------------------------
const versionsUrl = (userId: string, agentId: string, versionNo?: number) =>
  `${customAgentsUrl(userId, agentId)}/versions` +
  (versionNo === undefined ? "" : `/${encodeURIComponent(String(versionNo))}`);

export async function listMyAgentVersions(
  userId: string,
  agentId: string,
): Promise<AgentVersionSummary[]> {
  return requestJson(versionsUrl(userId, agentId), {
    schema: AgentVersionListSchema,
    fallbackMessage: i18n.t("common:errors.api.failedLoadAgentSHistory"),
  });
}

// One version in full: its agent.yaml and files, to compare with another.
export async function getMyAgentVersion(
  userId: string,
  agentId: string,
  versionNo: number,
): Promise<AgentVersionDetail> {
  return requestJson(versionsUrl(userId, agentId, versionNo), {
    schema: AgentVersionDetailSchema,
    fallbackMessage: i18n.t("common:errors.api.failedLoadVersion"),
  });
}

// A 422 carries `{message, errors, issues}` (the version no longer validates,
// e.g. a model since withdrawn) on the thrown ApiError's `detailObject`.
export async function restoreMyAgentVersion(
  userId: string,
  agentId: string,
  versionNo: number,
): Promise<Agent> {
  const data = await requestJson(`${versionsUrl(userId, agentId, versionNo)}/restore`, {
    method: "POST",
    csrf: true,
    schema: WireObjectSchema,
    fallbackMessage: i18n.t("common:errors.api.failedRestoreVersion"),
  });
  return transformAgent(data);
}

export async function deleteMyAgent(userId: string, agentId: string): Promise<void> {
  return requestVoid(customAgentsUrl(userId, agentId), {
    method: "DELETE",
    csrf: true,
    fallbackMessage: i18n.t("common:errors.api.failedDeleteAgent"),
  });
}

// Export: the agent as a `.zip` of its `agent.yaml` and every file it carries,
// saved straight to disk under the server's filename (`<slug>.zip`). The slug
// is the fallback name only if the bridge sends no Content-Disposition.
export async function exportMyAgent(
  userId: string,
  agentId: string,
  fallbackName = "agent",
): Promise<void> {
  const res = await requestRaw(`${customAgentsUrl(userId, agentId)}/export`, {
    accept: "application/zip",
    fallbackMessage: i18n.t("common:errors.api.failedExportAgent"),
  });
  const blob = await res.blob();
  // deepcode ignore DOMXSS: triggerBrowserDownload links a fresh blob: URL; the server's filename only sets the download attribute, never HTML.
  triggerBrowserDownload(
    blob,
    getFilenameFromDisposition(res.headers.get("Content-Disposition"), `${fallbackName}.zip`),
  );
}
