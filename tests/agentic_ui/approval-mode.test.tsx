// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const api = vi.hoisted(() => ({
  getLastApprovalMode: vi.fn(),
  setConversationApprovalMode: vi.fn(),
  setLastApprovalMode: vi.fn(),
}));
vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...api,
}));

import { ApprovalModePicker } from "@/features/chat/components/ApprovalModePicker";
import { HitlInputTakeover } from "@/features/chat/components/HitlInputTakeover";
import { useApprovalMode } from "@/features/chat/hooks/useApprovalMode";
import { nextApprovalMode } from "@/features/chat/lib/approvalMode";
import { transformConversationDetail } from "@/shared/lib/consts/transforms/conversation";
import { SHORTCUTS } from "@/shared/lib/shortcuts";
import { TooltipProvider } from "@/shared/ui/tooltip";

/** The approval modes in the chat (plan 39 A3). */

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

beforeEach(() => {
  api.getLastApprovalMode.mockReset().mockResolvedValue("ask_selected");
  api.setConversationApprovalMode.mockReset().mockImplementation(async (_u, _c, mode) => mode);
  api.setLastApprovalMode.mockReset().mockImplementation(async (_u, mode) => mode);
});

describe("the mode chip", () => {
  it("shows the mode and switches from its menu, one line per mode", async () => {
    const onChange = vi.fn();
    render(
      <TooltipProvider>
        <ApprovalModePicker mode="ask_changes" onChange={onChange} />
      </TooltipProvider>,
    );
    const chip = screen.getByRole("button", { name: "Approval mode: Ask before changes" });
    fireEvent.keyDown(chip, { key: "Enter" });
    const menu = await screen.findByRole("menu");
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items.map((i) => i.textContent)).toEqual([
      "Always askEvery tool call waits for you",
      "Ask before changesReading runs; anything that changes something asks",
      "Ask for selected toolsOnly code execution and the tools you picked ask",
      "AutopilotNothing asks",
    ]);
    expect(items[1].getAttribute("aria-checked")).toBe("true");
    fireEvent.click(items[3]);
    expect(onChange).toHaveBeenCalledWith("autopilot");
  });
});

describe("cycling", () => {
  it("goes most careful to most hands-off, then wraps", () => {
    expect(nextApprovalMode("always_ask")).toBe("ask_changes");
    expect(nextApprovalMode("ask_changes")).toBe("ask_selected");
    expect(nextApprovalMode("ask_selected")).toBe("autopilot");
    expect(nextApprovalMode("autopilot")).toBe("always_ask");
  });

  it("is listed among the keyboard shortcuts as Shift+Tab", () => {
    const shortcut = SHORTCUTS.find((s) => s.id === "composer.approvalMode");
    expect(shortcut?.labels).toEqual({ mac: "Shift+Tab", win: "Shift+Tab" });
  });
});

describe("the chat's mode", () => {
  it("is the chat's own, else your last mode, else Ask before changes", async () => {
    const own = renderHook(
      () => useApprovalMode({ userId: "u1", conversationId: "c1", conversationMode: "autopilot" }),
      { wrapper },
    );
    expect(own.result.current.mode).toBe("autopilot");

    const inherited = renderHook(
      () => useApprovalMode({ userId: "u1", conversationId: "c2", conversationMode: null }),
      { wrapper },
    );
    expect(inherited.result.current.mode).toBe("ask_changes"); // before the last mode loads
    await waitFor(() => expect(inherited.result.current.mode).toBe("ask_selected"));
  });

  it("switches a chat at once and saves it to the chat", async () => {
    const { result } = renderHook(
      () => useApprovalMode({ userId: "u1", conversationId: "c1", conversationMode: "ask_changes" }),
      { wrapper },
    );
    act(() => result.current.cycle());
    expect(result.current.mode).toBe("ask_selected");
    expect(api.setConversationApprovalMode).toHaveBeenCalledWith("u1", "c1", "ask_selected");
    expect(api.setLastApprovalMode).not.toHaveBeenCalled();
  });

  it("before a chat exists, saves the pick as your last mode", async () => {
    const { result } = renderHook(
      () => useApprovalMode({ userId: "u1", conversationId: null, conversationMode: null }),
      { wrapper },
    );
    act(() => result.current.setMode("always_ask"));
    expect(result.current.mode).toBe("always_ask");
    expect(api.setLastApprovalMode).toHaveBeenCalledWith("u1", "always_ask");
  });

  it("puts the previous mode back and reports it when the save fails", async () => {
    api.setConversationApprovalMode.mockRejectedValueOnce(new Error("offline"));
    const onError = vi.fn();
    const { result } = renderHook(
      () => useApprovalMode({ userId: "u1", conversationId: "c1", conversationMode: "ask_changes", onError }),
      { wrapper },
    );
    act(() => result.current.setMode("autopilot"));
    expect(result.current.mode).toBe("autopilot");
    await waitFor(() => expect(result.current.mode).toBe("ask_changes"));
    expect(onError).toHaveBeenCalled();
  });
});

describe("the conversation's data", () => {
  it("keeps a known mode and drops anything else", () => {
    const base = { id: "c1", agent: { id: "a", name: "A" }, isPrivate: false, messages: [],
                   created_at: "2026-11-28T10:00:00Z", updated_at: "2026-11-28T10:00:00Z" };
    expect(transformConversationDetail({ ...base, approvalMode: "autopilot" }).approvalMode).toBe("autopilot");
    expect(transformConversationDetail({ ...base, approvalMode: "yolo" }).approvalMode).toBeNull();
    expect(transformConversationDetail(base).approvalMode).toBeNull();
  });
});

describe("the approval card on Autopilot", () => {
  const batch = {
    interruptId: "int-1",
    threadId: "t1",
    content: {
      id: "int-1",
      value: {
        action_requests: [
          { name: "write_file", args: { file_path: "/a.md" } },
          { name: "edit_file", args: { file_path: "/b.md" } },
        ],
      },
    },
  };

  it("offers one explicit click to allow every waiting call", async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    render(<HitlInputTakeover interrupt={batch} pendingCount={1} onResolve={onResolve} autopilot />);
    fireEvent.click(screen.getByRole("button", { name: /Allow all 2/ }));
    await waitFor(() => expect(onResolve).toHaveBeenCalledWith([{ decision: "approve" }, { decision: "approve" }]));
  });

  it("offers nothing extra in the other modes", () => {
    render(<HitlInputTakeover interrupt={batch} pendingCount={1} onResolve={vi.fn()} autopilot={false} />);
    expect(screen.queryByRole("button", { name: /Allow all/ })).toBeNull();
  });

  it("never carries the approval-mode chip: the mode is set from the composer only", () => {
    render(<HitlInputTakeover interrupt={batch} pendingCount={1} onResolve={vi.fn()} autopilot />);
    expect(screen.queryByRole("button", { name: /Approval mode/ })).toBeNull();
  });
});
