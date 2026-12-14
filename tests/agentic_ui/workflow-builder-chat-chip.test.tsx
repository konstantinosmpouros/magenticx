// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { ChatInputBar } from "@/features/chat/components/ChatInputBar";
import { useWorkflowBuilder } from "@/features/chat/hooks/useWorkflowBuilder";
import type { MessageOut } from "@/shared/lib/types";
import { Textarea } from "@/shared/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";

/**
 * Builder mode in the composer (plan 50 §3.8, user fix 6): no banner above
 * the composer; a chip right of "+" — the builder's icon, "Workflow builder",
 * a ✕ — while the next message goes to the builder. The ✕, or Backspace in an
 * empty composer, leaves it, and the next message goes to the agent the
 * composer had before.
 */

const build = (value: Record<string, unknown>) => ({ type: "CUSTOM", name: "WORKFLOW_BUILD", value });
const TILE_EVENTS = [
  build({ buildId: "a1", workflowId: "wf_1", stage: "building", progress: 0.5, log: { ts: 1, text: "Added Schedule" } }),
  {
    type: "CUSTOM",
    name: "WORKFLOW_DRAFT",
    value: {
      buildId: "a1",
      workflowId: "wf_1",
      name: "Daily ops digest",
      steps: 3,
      issues: [],
      assumptions: [],
      summary: "Posts every morning.",
      status: "done",
    },
  },
];

const msg = (id: string, sender: "user" | "ai", extra: Partial<MessageOut> = {}) =>
  ({ id, sender, content: "", attachments: [], created_at: "2026-12-14T09:00:00Z", ...extra }) as unknown as MessageOut;

const ASKED = msg("u1", "user", { content: "a daily digest of #ops", command: { name: "workflow" } });
const ANSWERED = msg("a1", "ai", { agentId: "builder-1", agentName: "Workflow builder", rawEvents: TILE_EVENTS } as never);
const OMNI = { id: "omni", name: "Omni" };

/** The chat shell's wiring, cut down: the hook's mode feeds the composer, and a send goes where the inference handler would send it. */
function Shell({ messages, busy = false, initial = "" }: { messages: MessageOut[]; busy?: boolean; initial?: string }) {
  const [draft, setDraft] = useState(initial);
  const builder = useWorkflowBuilder({
    userId: "u",
    messages,
    liveTimeline: null,
    liveMessageId: busy ? "temp-a2" : null,
    busy,
    onStop: null,
  });
  // As `createInferenceHandlers`: a send without a command follows up on the builder, else the picker's agent.
  const nextAgent = builder.target?.agentId ?? OMNI.id;
  return (
    <TooltipProvider>
      <p data-testid="next-agent">{nextAgent}</p>
      <ChatInputBar
        attachments={[]}
        isPrivateMode={false}
        currentMessage={draft}
        setCurrentMessage={setDraft}
        handlePaste={() => {}}
        handleSendMessage={vi.fn()}
        isImageFile={() => false}
        getImageUrl={() => ""}
        handleImageClick={() => {}}
        removeAttachment={() => {}}
        handleFileUpload={() => {}}
        fileInputRef={{ current: null }}
        textareaRef={{ current: null }}
        containerRef={null}
        textareaMaxHeight={200}
        Tooltip={Tooltip}
        TooltipTrigger={TooltipTrigger}
        TooltipContent={TooltipContent}
        Textarea={Textarea}
        currentAgent={OMNI as never}
        agentMode={builder.composerMode}
      />
    </TooltipProvider>
  );
}

const chip = () => screen.queryByTestId("composer-mode-chip");
const exitButton = () => screen.getByRole("button", { name: "Stop using Workflow builder" });

describe("the builder-mode chip", () => {
  it("appears right of + once the builder's answer to /workflow settles, with no banner", () => {
    const { rerender } = render(<Shell messages={[ASKED, msg("temp-a2", "ai")]} busy />);
    // While the build runs, a message typed is queued for the conversation's agent: no chip.
    expect(chip()).toBeNull();
    expect(screen.getByTestId("next-agent")).toHaveTextContent("omni");

    rerender(<Shell messages={[ASKED, ANSWERED]} />);
    const shown = chip();
    expect(shown).not.toBeNull();
    expect(shown).toHaveTextContent("Workflow builder");
    expect(shown).toHaveAttribute("data-command", "workflow");
    expect(shown).toHaveAttribute("data-agent-id", "builder-1");
    // In the bottom row, straight after the + button.
    const plus = screen.getByRole("button", { name: "Add files and more" });
    expect(plus.nextElementSibling).toBe(shown);
    expect(screen.getByPlaceholderText("Ask the Workflow builder for changes...")).toBeInTheDocument();
    expect(screen.getByTestId("next-agent")).toHaveTextContent("builder-1");
    // The old banner is gone.
    expect(screen.queryByTestId("workflow-builder-mode")).toBeNull();
    expect(screen.queryByText(/Changes go to/)).toBeNull();
    expect(screen.queryByText(/Back to/)).toBeNull();
  });

  it("✕ removes it and the next message goes to the agent from before", async () => {
    render(<Shell messages={[ASKED, ANSWERED]} />);
    await act(async () => fireEvent.click(exitButton()));
    await waitFor(() => expect(chip()).toBeNull());
    expect(screen.getByTestId("next-agent")).toHaveTextContent("omni");
    expect(screen.getByPlaceholderText("Message Omni Agent...")).toBeInTheDocument();
  });

  it("Backspace in an empty composer removes it; with text it only deletes", async () => {
    render(<Shell messages={[ASKED, ANSWERED]} initial="x" />);
    const textarea = screen.getByPlaceholderText("Ask the Workflow builder for changes...");
    fireEvent.keyDown(textarea, { key: "Backspace" });
    expect(exitButton()).toBeInTheDocument();

    fireEvent.change(textarea, { target: { value: "" } });
    await act(async () => fireEvent.keyDown(textarea, { key: "Backspace" }));
    await waitFor(() => expect(chip()).toBeNull());
    expect(screen.getByTestId("next-agent")).toHaveTextContent("omni");
  });

  it("comes back for the next build after the user left", async () => {
    const { rerender } = render(<Shell messages={[ASKED, ANSWERED]} />);
    await act(async () => fireEvent.click(exitButton()));
    const again = msg("a3", "ai", { agentId: "builder-1", agentName: "Workflow builder", rawEvents: TILE_EVENTS } as never);
    rerender(<Shell messages={[ASKED, ANSWERED, msg("u3", "user", { command: { name: "workflow" } }), again]} />);
    expect(exitButton()).toBeInTheDocument();
  });
});
