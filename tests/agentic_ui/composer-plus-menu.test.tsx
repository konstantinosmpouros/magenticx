// @vitest-environment happy-dom
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The composer's "+" menu (Claude-style): Upload (Ctrl/Cmd+U), Research and
 * Deep research (plan 06), Workflow (toggles sharing one state with their
 * mode chips) and Commands (the "/" menu). Pinned:
 * - the five rows, their hints and the toggles' state;
 * - Upload opens the file picker; Ctrl/Cmd+U does too, but only while the
 *   composer can take files (else the browser keeps its key);
 * - Workflow switches the chip on and off, the chip's ✕ switches the menu's
 *   check off, and armed mode sends the next message as `/workflow`;
 * - Commands opens the same "/" menu typing "/" opens;
 * - arrow keys move through the rows (Radix).
 */
vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  getAgentCommands: vi.fn(),
}));

import { getAgentCommands } from "@/shared/lib/api";
import { ChatInputBar } from "@/features/chat/components/ChatInputBar";
import { useKeyboardShortcuts } from "@/features/chat/hooks/useKeyboardShortcuts";
import { useSlashCommands } from "@/features/chat/hooks/useSlashCommands";
import { useWorkflowBuilder } from "@/features/chat/hooks/useWorkflowBuilder";
import { useComposerCommandModes } from "@/features/chat/hooks/useComposerCommandModes";
import { createInferenceHandlers } from "@/features/inference";
import { detectShortcutPlatform } from "@/shared/lib/shortcuts";
import type { CommandRef, InferenceStartResponse, MessageOut, SlashCommand } from "@/shared/lib/types";
import { Textarea } from "@/shared/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";

const cmd = (name: string, overrides: Partial<SlashCommand> = {}): SlashCommand => ({
  name, kind: "prompt", description: name, argumentHint: "", readOnly: false,
  source: "builtin", available: true, unavailableReason: null, unavailableCode: null, runsPerHour: null,
  pauseSeconds: null, agent: null, agentName: null, ...overrides,
});
const CATALOG = [
  cmd("explain"),
  cmd("workflow", { kind: "agent", agent: "workflow-builder-v1", agentName: "Workflow builder" }),
  cmd("research", { kind: "agent", agent: "deep-research-v1", agentName: "Deep research", runsPerHour: 5 }),
  cmd("deep-research", { kind: "agent", agent: "deep-research-v1", agentName: "Deep research", runsPerHour: 5 }),
];

const TILE_EVENTS = [
  { type: "CUSTOM", name: "WORKFLOW_BUILD", value: { buildId: "a1", workflowId: "wf_1", stage: "done", progress: 1 } },
  {
    type: "CUSTOM",
    name: "WORKFLOW_DRAFT",
    value: { buildId: "a1", workflowId: "wf_1", name: "Daily ops digest", steps: 3, issues: [], assumptions: [], summary: "", status: "done" },
  },
];
const msg = (id: string, sender: "user" | "ai", extra: Partial<MessageOut> = {}) =>
  ({ id, sender, content: "", attachments: [], created_at: "2026-12-14T09:00:00Z", ...extra }) as unknown as MessageOut;
const ASKED = msg("u1", "user", { content: "a digest", command: { name: "workflow" } });
const ANSWERED = msg("a1", "ai", { agentId: "builder-1", agentName: "Workflow builder", rawEvents: TILE_EVENTS } as never);

/** The chat's wiring, cut down: the builder hook, the slash hook and the composer, and where a send would go. */
function Shell({
  messages = [],
  busy = false,
  onOpenPlugins = null,
}: {
  messages?: MessageOut[];
  busy?: boolean;
  onOpenPlugins?: (() => void) | null;
}) {
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<CommandRef | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Its own agent per render: the hook caches each agent's catalog for a minute.
  const [catalogAgent] = useState(() => `omni-${Math.random()}`);
  const modes = useComposerCommandModes({
    userId: "u", conversationId: "c1", messages, liveTimeline: null, liveMessageId: null, busy, onStop: null,
  });
  const slash = useSlashCommands({
    userId: "u", agentId: catalogAgent, draft, setDraft, setPendingCommand: setPending,
    runAction: vi.fn(), notify: vi.fn(), textareaRef,
  });
  // As `createInferenceHandlers`: the draft's command, else the mode's; a follow-up only without one.
  const command = pending ?? modes.command;
  const agent = (!command && modes.followUpAgentId) || "omni";
  return (
    <TooltipProvider>
      <p data-testid="send">{JSON.stringify({ agent, command: command?.name ?? null })}</p>
      <ChatInputBar
        attachments={[]}
        isPrivateMode={false}
        currentMessage={draft}
        setCurrentMessage={setDraft}
        slash={slash}
        handlePaste={() => {}}
        handleSendMessage={vi.fn()}
        isImageFile={() => false}
        getImageUrl={() => ""}
        handleImageClick={() => {}}
        removeAttachment={() => {}}
        handleFileUpload={() => {}}
        fileInputRef={fileInputRef}
        textareaRef={textareaRef}
        containerRef={null}
        textareaMaxHeight={200}
        Tooltip={Tooltip}
        TooltipTrigger={TooltipTrigger}
        TooltipContent={TooltipContent}
        Textarea={Textarea}
        currentAgent={{ name: "Omni" }}
        agentMode={modes.composerMode}
        commandModes={modes.toggles}
        onOpenPlugins={onOpenPlugins}
      />
    </TooltipProvider>
  );
}

const plus = () => screen.getByRole("button", { name: "Add files and more" });
const openMenu = async () => {
  fireEvent.pointerDown(plus(), { button: 0, pointerType: "mouse" });
  return screen.findByRole("menu");
};
const workflowRow = () => screen.getByRole("menuitemcheckbox", { name: /Workflow builder/ });
const researchRow = () => screen.getByRole("menuitemcheckbox", { name: /^Research/ });
const deepRow = () => screen.getByRole("menuitemcheckbox", { name: /^Deep research/ });
const chip = () => screen.queryByTestId("composer-mode-chip");
const sendState = () => JSON.parse(screen.getByTestId("send").textContent ?? "{}") as { agent: string; command: string | null };
const catalogLoaded = () => waitFor(() => expect(getAgentCommands).toHaveBeenCalled());

beforeEach(() => {
  vi.mocked(getAgentCommands).mockReset();
  vi.mocked(getAgentCommands).mockResolvedValue(CATALOG);
});

describe("the + menu", () => {
  it("shows Upload, Research, Deep research, Workflow and Commands with their hints and the toggles' state", async () => {
    render(<Shell />);
    await catalogLoaded();
    await openMenu();
    const upload = await screen.findByRole("menuitem", { name: "Upload files" });
    const hint = detectShortcutPlatform() === "mac" ? "Cmd+U" : "Ctrl+U";
    expect(upload).toHaveTextContent(hint);
    expect(upload).toHaveAttribute("aria-keyshortcuts");
    await waitFor(() => expect(workflowRow()).not.toHaveAttribute("aria-disabled"));
    expect(workflowRow()).toHaveAttribute("aria-checked", "false");
    const commands = screen.getByRole("menuitem", { name: "Slash commands" });
    expect(commands).toHaveTextContent("/");
    expect(researchRow()).toHaveAttribute("aria-checked", "false");
    expect(deepRow()).toHaveAttribute("aria-checked", "false");
    expect(screen.getAllByRole("menuitem").length + screen.getAllByRole("menuitemcheckbox").length).toBe(5);
    // In menu order: Upload, Research, Deep research, Workflow, Commands.
    const rows = [...screen.getAllByRole("menuitem"), ...screen.getAllByRole("menuitemcheckbox")]
      .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
      .map((row) => row.getAttribute("aria-label") ?? row.textContent);
    expect(rows[1]).toMatch(/^Research/);
    expect(rows[2]).toMatch(/^Deep research/);
    expect(rows[3]).toMatch(/Workflow builder/);
  });

  it("Upload opens the file picker", async () => {
    const { container } = render(<Shell />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const click = vi.spyOn(input, "click").mockImplementation(() => {});
    await openMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Upload files" }));
    expect(click).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("moves through the rows with the arrow keys", async () => {
    render(<Shell />);
    await catalogLoaded();
    fireEvent.keyDown(plus(), { key: "Enter" });
    await screen.findByRole("menu");
    const upload = screen.getByRole("menuitem", { name: "Upload files" });
    await waitFor(() => expect(document.activeElement).toBe(upload));
    fireEvent.keyDown(upload, { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(researchRow()));
    fireEvent.keyDown(researchRow(), { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(deepRow()));
    fireEvent.keyDown(deepRow(), { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(workflowRow()));
    fireEvent.keyDown(workflowRow(), { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Slash commands" })));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    await waitFor(() => expect(document.activeElement).toBe(workflowRow()));
  });
});

describe("Workflow", () => {
  it("switches the chip on; the next message runs /workflow on the conversation's agent", async () => {
    render(<Shell />);
    await catalogLoaded();
    await openMenu();
    await waitFor(() => expect(workflowRow()).not.toHaveAttribute("aria-disabled"));
    await act(async () => fireEvent.click(workflowRow()));
    await waitFor(() => expect(chip()).not.toBeNull());
    expect(chip()).toHaveTextContent("Workflow builder");
    expect(chip()).toHaveAttribute("data-command", "workflow");
    expect(screen.getByPlaceholderText("Describe the workflow to build...")).toBeInTheDocument();
    expect(sendState()).toEqual({ agent: "omni", command: "workflow" });

    await openMenu();
    expect(workflowRow()).toHaveAttribute("aria-checked", "true");
  });

  it("the chip's ✕ switches the menu's check off and restores plain sends", async () => {
    render(<Shell />);
    await catalogLoaded();
    await openMenu();
    await waitFor(() => expect(workflowRow()).not.toHaveAttribute("aria-disabled"));
    await act(async () => fireEvent.click(workflowRow()));
    await waitFor(() => expect(chip()).not.toBeNull());

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop using Workflow builder" })));
    await waitFor(() => expect(chip()).toBeNull());
    expect(sendState()).toEqual({ agent: "omni", command: null });
    await openMenu();
    expect(workflowRow()).toHaveAttribute("aria-checked", "false");
  });

  it("after a builder answer it is the follow-up mode: off leaves it, on comes back to it", async () => {
    render(<Shell messages={[ASKED, ANSWERED]} />);
    expect(chip()).toHaveAttribute("data-agent-id", "builder-1");
    expect(sendState()).toEqual({ agent: "builder-1", command: null });

    await openMenu();
    expect(workflowRow()).toHaveAttribute("aria-checked", "true");
    await act(async () => fireEvent.click(workflowRow()));
    await waitFor(() => expect(chip()).toBeNull());
    expect(sendState()).toEqual({ agent: "omni", command: null });

    await openMenu();
    await act(async () => fireEvent.click(workflowRow()));
    await waitFor(() => expect(chip()).toHaveAttribute("data-agent-id", "builder-1"));
    expect(sendState()).toEqual({ agent: "builder-1", command: null });
  });

  it("cannot be switched on while a run goes", async () => {
    render(<Shell busy />);
    await catalogLoaded();
    await openMenu();
    expect(workflowRow()).toHaveAttribute("aria-disabled", "true");
    expect(workflowRow()).toHaveTextContent("Available when the answer finishes");
  });
});

describe("Research and Deep research", () => {
  const RESEARCH_EVENTS = [
    { type: "CUSTOM", name: "RESEARCH_PROGRESS", value: { researchId: "r1", stage: "done", mode: "deep" } },
    {
      type: "CUSTOM",
      name: "RESEARCH_REPORT",
      value: { researchId: "r1", documentPath: "/conversation/output/eu-ai-act.md", title: "EU AI Act duties" },
    },
  ];
  const RESEARCH_ASKED = msg("u1", "user", { content: "EU AI Act", command: { name: "deep-research" } });
  const RESEARCH_ANSWERED = msg("r1", "ai", {
    agentId: "research-1", agentName: "Deep research", rawEvents: RESEARCH_EVENTS,
  } as never);

  it("switches its chip on; the next message runs /research or /deep-research on the conversation's agent", async () => {
    render(<Shell />);
    await catalogLoaded();
    await openMenu();
    await waitFor(() => expect(researchRow()).not.toHaveAttribute("aria-disabled"));
    await act(async () => fireEvent.click(researchRow()));
    await waitFor(() => expect(chip()).toHaveAttribute("data-command", "research"));
    expect(chip()).toHaveTextContent("Research");
    expect(screen.getByPlaceholderText("Ask a research question...")).toBeInTheDocument();
    expect(sendState()).toEqual({ agent: "omni", command: "research" });
    await openMenu();
    await act(async () => fireEvent.click(deepRow()));
    await waitFor(() => expect(chip()).toHaveAttribute("data-command", "deep-research"));
    expect(chip()).toHaveTextContent("Deep research");
    expect(screen.getByPlaceholderText("Ask a deep research question...")).toBeInTheDocument();
    expect(sendState()).toEqual({ agent: "omni", command: "deep-research" });
    await openMenu();
    expect(researchRow()).toHaveAttribute("aria-checked", "false");
    expect(deepRow()).toHaveAttribute("aria-checked", "true");
  });

  it("one mode at a time: Research on turns the armed Workflow off, and back", async () => {
    render(<Shell />);
    await catalogLoaded();
    await openMenu();
    await waitFor(() => expect(workflowRow()).not.toHaveAttribute("aria-disabled"));
    await act(async () => fireEvent.click(workflowRow()));
    await waitFor(() => expect(chip()).toHaveAttribute("data-command", "workflow"));

    await openMenu();
    await act(async () => fireEvent.click(researchRow()));
    await waitFor(() => expect(chip()).toHaveAttribute("data-command", "research"));
    expect(sendState()).toEqual({ agent: "omni", command: "research" });
    await openMenu();
    expect(workflowRow()).toHaveAttribute("aria-checked", "false");
    expect(researchRow()).toHaveAttribute("aria-checked", "true");

    await act(async () => fireEvent.click(workflowRow()));
    await waitFor(() => expect(chip()).toHaveAttribute("data-command", "workflow"));
    expect(sendState()).toEqual({ agent: "omni", command: "workflow" });
  });

  it("is dimmed without a web search connector, saying where to add one", async () => {
    vi.mocked(getAgentCommands).mockResolvedValue([
      cmd("workflow", { kind: "agent", agent: "workflow-builder-v1" }),
      cmd("research", {
        kind: "agent", agent: "deep-research-v1", available: false,
        unavailableReason: "Needs a web search server.", unavailableCode: "web_search",
      }),
      cmd("deep-research", {
        kind: "agent", agent: "deep-research-v1", available: false,
        unavailableReason: "Needs a web search server.", unavailableCode: "web_search",
      }),
    ]);
    render(<Shell />);
    await catalogLoaded();
    await openMenu();
    await waitFor(() => expect(researchRow()).toHaveAttribute("aria-disabled", "true"));
    expect(researchRow()).toHaveTextContent("Add a web search connector in Plugins, or pick a model whose provider offers web search");
    expect(deepRow()).toHaveAttribute("aria-disabled", "true");
    expect(workflowRow()).not.toHaveAttribute("aria-disabled");
  });

  it("leads to Plugins without a web search connector, when the chat can go there", async () => {
    vi.mocked(getAgentCommands).mockResolvedValue([
      cmd("workflow", { kind: "agent", agent: "workflow-builder-v1" }),
      cmd("research", {
        kind: "agent", agent: "deep-research-v1", available: false,
        unavailableReason: "Needs a web search server.", unavailableCode: "web_search",
      }),
      cmd("deep-research", {
        kind: "agent", agent: "deep-research-v1", available: false,
        unavailableReason: "Needs a web search server.", unavailableCode: "web_search",
      }),
    ]);
    const onOpenPlugins = vi.fn();
    render(<Shell onOpenPlugins={onOpenPlugins} />);
    await catalogLoaded();
    await openMenu();
    const row = await screen.findByRole("menuitem", {
      name: "Research: add a web search connector in Plugins, or pick a model whose provider offers web search",
    });
    expect(
      screen.getByRole("menuitem", {
        name: "Deep research: add a web search connector in Plugins, or pick a model whose provider offers web search",
      }),
    ).toBeInTheDocument();
    await waitFor(() => expect(row).not.toHaveAttribute("aria-disabled"));
    expect(row).toHaveTextContent("Add a web search connector in Plugins, or pick a model whose provider offers web search");
    await act(async () => fireEvent.click(row));
    expect(onOpenPlugins).toHaveBeenCalledOnce();
    // It led away: the mode was not switched on.
    expect(chip()).toBeNull();
  });

  it("after a Deep research answer it follows the report up in that mode; leaving restores plain sends", async () => {
    render(<Shell messages={[RESEARCH_ASKED, RESEARCH_ANSWERED]} />);
    expect(chip()).toHaveAttribute("data-agent-id", "research-1");
    expect(chip()).toHaveAttribute("data-command", "deep-research");
    expect(chip()).toHaveTextContent("Deep research");
    expect(sendState()).toEqual({ agent: "research-1", command: null });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop using Deep research" })));
    await waitFor(() => expect(chip()).toBeNull());
    expect(sendState()).toEqual({ agent: "omni", command: null });
  });
});

describe("Commands", () => {
  it("opens the same / menu typing / opens", async () => {
    render(<Shell />);
    await catalogLoaded();
    await openMenu();
    const commands = screen.getByRole("menuitem", { name: "Slash commands" });
    await waitFor(() => expect(commands).not.toHaveAttribute("aria-disabled"));
    await act(async () => fireEvent.click(commands));
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue("/"));
    // The "/" menu is open, offering the agent's commands, owned by the textarea as when typing.
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveAttribute("aria-expanded", "true"));
    expect(screen.getByRole("textbox")).toHaveAttribute("aria-controls", "slash-command-menu");
    expect(await screen.findByText("/explain")).toBeInTheDocument();
    expect(screen.getByText("/workflow")).toBeInTheDocument();
  });
});

describe("builder mode, armed", () => {
  const props = (messages: MessageOut[], busy = false) => ({
    userId: "u", conversationId: "c1", messages, liveTimeline: null, liveMessageId: null, busy, onStop: null,
  });

  it("ends once its message is on screen and comes back if that message is taken back", () => {
    const hook = renderHook((p) => useWorkflowBuilder(p), { initialProps: props([]) });
    act(() => hook.result.current.toggle.toggle());
    expect(hook.result.current.command).toEqual({ name: "workflow" });
    hook.rerender(props([msg("temp-u1", "user")], true));
    expect(hook.result.current.command).toBeNull();
    expect(hook.result.current.composerMode).toBeNull();
    // The start failed: the optimistic message is gone, the mode is back.
    hook.rerender(props([]));
    expect(hook.result.current.command).toEqual({ name: "workflow" });
  });

  it("sends the draft with the /workflow command and never writes it into the draft's command", async () => {
    const startResponse = { runId: "r1" } as unknown as InferenceStartResponse;
    const ctx = {
      userId: "u1", selectedAgent: "agent-1", isPrivateMode: false, messages: [] as MessageOut[],
      attachments: [] as File[], agents: [{ id: "agent-1", name: "Omni" }], currentConversation: null,
      currentMessage: "a daily digest of #ops", pendingCommand: null, modeCommand: { name: "workflow" },
      isSendingMessage: false, setMessages: vi.fn(), setCurrentMessage: vi.fn(), getQuote: () => null, setQuote: vi.fn(), setPendingCommand: vi.fn(),
      setAttachments: vi.fn(), setIsSendingMessage: vi.fn(), setCurrentConversation: vi.fn(), setConversations: vi.fn(),
      toast: vi.fn(), setThinkingState: vi.fn(), setShowAiTransition: vi.fn(), streamAbortRef: { current: null },
      beginInferenceRun: vi.fn(async () => startResponse), stopActiveInferenceRun: vi.fn(), persistUIState: vi.fn(),
    };
    await createInferenceHandlers(ctx as never).handleSendMessage();
    expect(ctx.beginInferenceRun).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: "agent-1",
        message: expect.objectContaining({ content: "a daily digest of #ops", command: { name: "workflow" } }),
      }),
    );

    const failing = { ...ctx, setPendingCommand: vi.fn(), beginInferenceRun: vi.fn(async () => { throw new Error("down"); }) };
    await createInferenceHandlers(failing as never).handleSendMessage();
    expect(failing.setPendingCommand).toHaveBeenLastCalledWith(null);
  });
});

describe("Ctrl/Cmd+U", () => {
  const press = () => {
    const mac = detectShortcutPlatform() === "mac";
    const event = new KeyboardEvent("keydown", {
      key: "u", code: "KeyU", ctrlKey: !mac, metaKey: mac, bubbles: true, cancelable: true,
    });
    window.dispatchEvent(event);
    return event;
  };

  it("opens the file picker while the composer can take files, and leaves the browser's key alone otherwise", () => {
    const open = vi.fn();
    let ready = true;
    renderHook(() =>
      useKeyboardShortcuts({
        actions: { "attachments.open": open },
        context: { canTogglePrivateMode: false, canOpenAttachments: () => ready },
      }),
    );
    expect(press().defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);

    ready = false;
    expect(press().defaultPrevented).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
  });
});
