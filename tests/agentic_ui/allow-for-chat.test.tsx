// @vitest-environment happy-dom
import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Allow for this chat": the approval card's third button and the list in the
 * composer's Approvals panel. Pinned: the button stands only where the backend
 * offers it, for one call or several of the same tool; it never replaces a plain
 * answer; a tool leaves the list at once and comes back when that fails; names
 * are people's words, never keys.
 */
const api = vi.hoisted(() => ({ takeBackAllowedTool: vi.fn(), getMcpServers: vi.fn() }));
vi.mock("@/shared/lib/api", async (original) => ({ ...(await original<object>()), ...api }));

import { ApprovalCard } from "@/features/chat/components/ApprovalCard";
import { RunSettingsPicker } from "@/features/chat/components/RunSettingsPicker";
import { presentAllowedTool, useAllowedTools } from "@/features/chat/hooks/useAllowedTools";
import { canAllowForChat } from "@/features/inference/hitl";
import { toResumeWireBody } from "@/shared/lib/api/inference";
import type { ConversationDetail } from "@/shared/lib/types";
import { TooltipProvider } from "@/shared/ui/tooltip";

const ALL = ["approve", "edit", "reject", "respond"];

/** An approval of `execute` calls; one per key, null = no offer. */
const approval = (...keys: (string | null)[]) => ({
  interruptId: `int-${keys.join("-")}`,
  threadId: "t",
  content: {
    value: {
      action_requests: keys.map(() => ({ name: "execute", args: { command: "ls" } })),
      review_configs: keys.map((key) => ({
        action_name: "execute",
        allowed_decisions: key ? [...ALL, `allow_for_chat:${key}`] : ALL,
      })),
    },
  },
});

const chatButtons = () => screen.queryAllByRole("button", { name: "Allow for this chat" });

describe("the card's button", () => {
  it("is offered for one tool that every action offers", () => {
    expect(canAllowForChat(approval("execute").content)).toBe(true);
    expect(canAllowForChat(approval("execute", "execute").content)).toBe(true);
    expect(canAllowForChat(approval("execute", "a/b").content)).toBe(false);
    expect(canAllowForChat(approval("execute", null).content)).toBe(false);
    expect(canAllowForChat(approval(null).content)).toBe(false);
    expect(canAllowForChat({ value: { action_requests: [{ name: "execute" }] } })).toBe(false);
    expect(canAllowForChat(null)).toBe(false);
  });

  it("allows the call for the chat, and says so", async () => {
    const onResolve = vi.fn();
    const onAllowForChat = vi.fn().mockResolvedValue(undefined);
    render(<ApprovalCard interrupt={approval("execute")} onResolve={onResolve} onAllowForChat={onAllowForChat} />);
    await userEvent.click(chatButtons()[0]);
    expect(onAllowForChat).toHaveBeenCalledWith([{ decision: "approve" }]);
    expect(onResolve).not.toHaveBeenCalled();
    expect(await screen.findByRole("status")).toHaveTextContent(/Allowed.*for this chat/);
  });

  it("stands in a card of several calls until one is decided", async () => {
    const onAllowForChat = vi.fn().mockResolvedValue(undefined);
    render(<ApprovalCard interrupt={approval("execute", "execute")} onResolve={vi.fn()} onAllowForChat={onAllowForChat} />);
    expect(chatButtons()).toHaveLength(1);
    await userEvent.click(screen.getAllByRole("button", { name: /^Allow: |^Allow$/ })[0]);
    expect(chatButtons()).toHaveLength(0);
    expect(onAllowForChat).not.toHaveBeenCalled();
  });

  it("is absent without the offer, and where the chat cannot hold one", () => {
    const { unmount } = render(
      <ApprovalCard interrupt={approval(null)} onResolve={vi.fn()} onAllowForChat={vi.fn()} />,
    );
    expect(chatButtons()).toHaveLength(0);
    unmount();
    render(<ApprovalCard interrupt={approval("execute")} onResolve={vi.fn()} />);
    expect(chatButtons()).toHaveLength(0);
  });

  it("tells the backend only that it is for the chat, never which tool", () => {
    const body = { interruptId: "i", threadId: "t", decision: "approve" as const };
    expect(toResumeWireBody({ ...body, allowForChat: true })).toMatchObject({ allowForChat: true });
    expect(toResumeWireBody({ ...body, allowForChat: false })).not.toHaveProperty("allowForChat");
  });
});

describe("a tool's name", () => {
  const origin = { serverName: "Tavily", logo: "/tavily.svg", site: null, tool: "tavily_search", readOnly: true, destructive: false };

  it("is people's words, with the connector's mark", () => {
    expect(presentAllowedTool("r-tavily-9f2c/tavily_search", origin)).toMatchObject({
      title: "Tavily · Search",
      server: { logo: "/tavily.svg" },
    });
    expect(presentAllowedTool("execute", null).title).toBe("Run a command");
    // The connector was removed since: its id is never shown.
    expect(presentAllowedTool("r-gone-9f2c/send_note", null).title).toBe("Send note");
  });
});

describe("the list in the Approvals panel", () => {
  const openPanel = async (tools: string[], takeBack = vi.fn()) => {
    render(
      <TooltipProvider>
        <RunSettingsPicker
          mode="ask_changes"
          onModeChange={vi.fn()}
          allowed={{ tools: tools.map((key) => presentAllowedTool(key, null)), takeBack }}
        />
      </TooltipProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: /Run settings/ }));
    return within(await screen.findByRole("dialog"));
  };

  it("is absent while nothing is allowed", async () => {
    const panel = await openPanel([]);
    expect(panel.queryByText("Allowed in this chat")).toBeNull();
  });

  it("names each tool, scrolls on its own, and takes one back", async () => {
    const takeBack = vi.fn();
    const panel = await openPanel(["execute", "write_file"], takeBack);
    const list = panel.getByRole("list", { name: "Allowed in this chat" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(list).toHaveClass("overflow-y-auto");
    await userEvent.click(within(list).getByRole("button", { name: "Ask again: Write a file" }));
    expect(takeBack).toHaveBeenCalledWith("write_file");
  });
});

describe("taking a tool back", () => {
  beforeEach(() => {
    api.takeBackAllowedTool.mockReset();
    api.getMcpServers.mockReset().mockResolvedValue({ servers: [], catalogue: [] });
  });

  const use = (onError = vi.fn()) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    return renderHook(
      () => {
        const [conversation, setCurrentConversation] = useState<ConversationDetail | null>({
          id: "c1",
          allowedTools: ["execute", "write_file"],
        } as ConversationDetail);
        return useAllowedTools({ userId: "u1", conversation, setCurrentConversation, onError });
      },
      { wrapper },
    );
  };
  const keys = (hook: ReturnType<typeof use>) => hook.result.current.tools.map((tool) => tool.key);

  it("leaves the list at once and stays gone", async () => {
    let answer: (left: string[]) => void = () => {};
    api.takeBackAllowedTool.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const hook = use();
    act(() => hook.result.current.takeBack("execute"));
    expect(keys(hook)).toEqual(["write_file"]);
    expect(api.takeBackAllowedTool).toHaveBeenCalledWith("u1", "c1", "execute");
    await act(async () => answer(["write_file"]));
    expect(keys(hook)).toEqual(["write_file"]);
  });

  it("comes back when that fails, and says so", async () => {
    const onError = vi.fn();
    api.takeBackAllowedTool.mockRejectedValue(new Error("503"));
    const hook = use(onError);
    act(() => hook.result.current.takeBack("execute"));
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(keys(hook)).toEqual(["execute", "write_file"]));
  });
});
