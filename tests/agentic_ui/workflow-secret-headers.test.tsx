// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import catalogJson from "./fixtures/workflow-catalog.json";
import { SchemaForm } from "@/features/workflows/components/builder/builder_parts/SchemaForm";
import {
  SECRET_HEADER_REF,
  WorkflowDraftContext,
  isSecretHeaderName,
  secretHeaderState,
} from "@/features/workflows/lib/builder/secretHeaders";
import { kindFields } from "@/features/workflows/lib/builder/validate";
import { WorkflowCatalogSchema } from "@/shared/lib/schemas";
import type { WorkflowNodeKindInfo, WorkflowSpec } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/**
 * Secret header values of an HTTP request step (plan 50 §9, R11): a
 * secret-looking header is write-only. A saved one shows "•••• saved" with
 * Replace / Remove and never its value; saving goes to `PUT …/header-secrets`
 * (after the draft is saved) and leaves `[saved secret]` in the draft;
 * Remove deletes it and empties the header; a templated value stays text.
 */

const api = vi.hoisted(() => ({
  putWorkflowHeaderSecret: vi.fn(async () => undefined),
  deleteWorkflowHeaderSecret: vi.fn(async () => undefined),
}));

vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  ...api,
}));

const catalog = WorkflowCatalogSchema.parse(catalogJson) as WorkflowNodeKindInfo[];
const fetchInfo = catalog.find((entry) => entry.kind === "fetch")!;

function spec(headers: Record<string, string>): WorkflowSpec {
  return {
    version: 1,
    name: "Secrets",
    inputs: [],
    nodes: [
      { id: "start", kind: "trigger.manual", label: null, config: {}, position: { x: 0, y: 0 } },
      { id: "get", kind: "fetch", label: "Get", config: { url: "https://api.acme.test/v1", headers }, position: { x: 0, y: 0 } },
    ],
    edges: [{ id: "e1", source: "start", target: "get" }],
  };
}

const flush = vi.fn(async () => true);

function renderHeaders(headers: Record<string, string>, kind = "fetch") {
  const onChange = vi.fn();
  const current = spec(headers);
  if (kind !== "fetch") current.nodes[1] = { ...current.nodes[1], kind };
  render(
    <WorkflowDraftContext.Provider value={{ workflowId: "wf-1", flush }}>
      <SchemaForm
        nodeId="get"
        fields={kindFields(fetchInfo)}
        config={current.nodes[1].config}
        onChange={onChange}
        issues={[]}
        paths={[]}
        barePaths={[]}
        spec={current}
      />
    </WorkflowDraftContext.Provider>,
  );
  return onChange;
}

const lastHeaders = (onChange: ReturnType<typeof vi.fn>) =>
  (onChange.mock.lastCall?.[0] as Record<string, unknown>).headers as Record<string, string>;

beforeEach(() => {
  useWorkspaceStore.setState({ userId: "u1", pendingDeletion: null });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("secret header names and states", () => {
  it("matches the backend's credential-looking names", () => {
    for (const name of ["Authorization", "X-Api-Key", "Cookie", "x-auth-token", "Session-Id"]) {
      expect(isSecretHeaderName(name)).toBe(true);
    }
    for (const name of ["Accept", "Content-Type", "User-Agent", ""]) expect(isSecretHeaderName(name)).toBe(false);
  });
  it("never treats a value as showable unless it is a template", () => {
    expect(secretHeaderState(SECRET_HEADER_REF)).toBe("saved");
    expect(secretHeaderState("Bearer legacy-literal")).toBe("saved");
    expect(secretHeaderState("Bearer {{input.token}}")).toBe("template");
    expect(secretHeaderState("  ")).toBe("empty");
    expect(secretHeaderState(undefined)).toBe("empty");
  });
});

describe("the write-only header field", () => {
  it("shows a saved value only as saved, and a legacy literal is never echoed", () => {
    renderHeaders({ Authorization: SECRET_HEADER_REF, "X-Api-Key": "sk-live-legacy", Accept: "application/json" });
    expect(screen.getByRole("group", { name: "Entry 1 value: saved" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Entry 2 value: saved" })).toBeTruthy();
    expect(document.body.innerHTML).not.toContain("sk-live-legacy");
    expect(document.body.innerHTML).not.toContain(SECRET_HEADER_REF);
    // Its name is locked while a value is saved under it; a plain header stays editable.
    expect((screen.getByLabelText("Entry 1 name") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("Entry 3 name") as HTMLInputElement).disabled).toBe(false);
  });

  it("saves a typed value write-only and keeps only the reference in the draft", async () => {
    const onChange = renderHeaders({ Authorization: "" });
    const input = screen.getByLabelText("Entry 1 value") as HTMLInputElement;
    expect(input.type).toBe("password");
    fireEvent.change(input, { target: { value: "  Bearer sk-live-123  " } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(flush).toHaveBeenCalled();
    expect(api.putWorkflowHeaderSecret).toHaveBeenCalledWith("u1", "wf-1", {
      nodeId: "get",
      header: "Authorization",
      value: "Bearer sk-live-123",
    });
    expect(lastHeaders(onChange)).toEqual({ Authorization: SECRET_HEADER_REF });
    expect(JSON.stringify(onChange.mock.calls)).not.toContain("sk-live");
  });

  it("keeps a templated value as text, not a secret", async () => {
    const onChange = renderHeaders({ Authorization: "" });
    fireEvent.change(screen.getByLabelText("Entry 1 value"), { target: { value: "Bearer {{input.token}}" } });
    fireEvent.keyDown(screen.getByLabelText("Entry 1 value"), { key: "Enter" });
    await waitFor(() => expect(lastHeaders(onChange)).toEqual({ Authorization: "Bearer {{input.token}}" }));
    expect(api.putWorkflowHeaderSecret).not.toHaveBeenCalled();
  });

  it("replaces and removes a saved value", async () => {
    const onChange = renderHeaders({ Authorization: SECRET_HEADER_REF });
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    expect((screen.getByLabelText("Entry 1 value") as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Keep saved" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    });
    expect(api.deleteWorkflowHeaderSecret).toHaveBeenCalledWith("u1", "wf-1", "get", "Authorization");
    expect(lastHeaders(onChange)).toEqual({ Authorization: "" });
  });

  it("shows the bridge's refusal without changing the draft", async () => {
    api.putWorkflowHeaderSecret.mockRejectedValueOnce(new Error("Stored keys are unavailable right now."));
    const onChange = renderHeaders({ Authorization: "" });
    fireEvent.change(screen.getByLabelText("Entry 1 value"), { target: { value: "k-1" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(screen.getByRole("alert").textContent).toContain("unavailable");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("leaves other steps' maps alone", () => {
    renderHeaders({ Authorization: "Bearer {{input.t}}" }, "llm");
    expect(screen.queryByRole("group", { name: /saved/ })).toBeNull();
  });
});
