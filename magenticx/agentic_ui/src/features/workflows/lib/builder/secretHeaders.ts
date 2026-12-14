import { createContext } from "react";

/**
 * Secret header values of an HTTP request step (plan 50 §9, R11).
 *
 * A header whose name looks like it carries a credential (`Authorization`,
 * `X-Api-Key`, `Cookie` …) is write-only: its value goes to the user's
 * secrets store through `PUT …/header-secrets`, and the draft keeps
 * `SECRET_HEADER_REF` in its place. The builder never shows a value back.
 * The name list is the backend's (`harness/workflows/header_secrets.py`).
 */

/** What the draft holds instead of a secret header value. */
export const SECRET_HEADER_REF = "[saved secret]";

const SECRET_NAME_PARTS = [
  "authorization",
  "cookie",
  "token",
  "secret",
  "key",
  "password",
  "passwd",
  "auth",
  "session",
  "credential",
  "signature",
] as const;

/** Whether a header name looks like it carries a credential. */
export function isSecretHeaderName(name: string): boolean {
  const lowered = name.trim().toLowerCase();
  return Boolean(lowered) && SECRET_NAME_PARTS.some((part) => lowered.includes(part));
}

/** A value with a `{{ … }}` reference: rendered at run time, not a stored secret. */
export function isTemplateValue(value: string): boolean {
  return value.includes("{{");
}

/**
 * How a secret header's value shows: `saved` (a reference, or a legacy value
 * the server has not moved yet — never shown either way), `template` (plain
 * text, rendered at run time) or `empty`.
 */
export type SecretHeaderState = "saved" | "template" | "empty";

export function secretHeaderState(value: unknown): SecretHeaderState {
  if (typeof value !== "string" || !value.trim()) return "empty";
  if (value === SECRET_HEADER_REF) return "saved";
  return isTemplateValue(value) ? "template" : "saved";
}

/** The saved workflow the builder edits, and how to save its draft now: what a write-only field needs. */
export type WorkflowDraftHandle = {
  workflowId: string | null;
  flush: () => Promise<boolean>;
};

export const WorkflowDraftContext = createContext<WorkflowDraftHandle>({
  workflowId: null,
  flush: async () => false,
});
