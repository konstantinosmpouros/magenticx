// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { ChatInputBar } from "@/features/chat/components/ChatInputBar";
import { useResearchMode } from "@/features/chat/hooks/useResearchMode";
import type { MessageOut } from "@/shared/lib/types";
import { Textarea } from "@/shared/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";

/**
 * An agent command's mode in the composer (plan 50 §3.8, plan 06): a chip right
 * of "+" — the mode's icon, "Research", a ✕ — while the next message goes to
 * its agent. The ✕, or Backspace in an empty composer, leaves it, and the next
 * message goes to the agent the composer had before.
 */

const REPORT_EVENTS = [
  {
    type: "CUSTOM",
    name: "RESEARCH_REPORT",
    value: { researchId: "r1", documentPath: "/conversation/output/eu.md", title: "EU AI Act duties" },
  },
];

const msg = (id: string, sender: "user" | "ai", extra: Partial<MessageOut> = {}) =>
  ({ id, sender, content: "", attachments: [], created_at: "2026-12-14T09:00:00Z", ...extra }) as unknown as MessageOut;

const ASKED = msg("u1", "user", { content: "EU AI Act", command: { name: "research" } });
const ANSWERED = msg("a1", "ai", { agentId: "research-1", agentName: "Deep research", rawEvents: REPORT_EVENTS } as never);
const OMNI = { id: "omni", name: "Omni" };

/** The chat shell's wiring, cut down: the hook's mode feeds the composer, and a send goes where the inference handler would send it. */
function Shell({ messages, busy = false, initial = "" }: { messages: MessageOut[]; busy?: boolean; initial?: string }) {
  const [draft, setDraft] = useState(initial);
  const research = useResearchMode("research", {
    userId: "u",
    messages,
    liveTimeline: null,
    liveMessageId: busy ? "temp-a2" : null,
    busy,
    onStop: null,
  });
  // As `createInferenceHandlers`: a send without a command follows up on the mode's agent, else the picker's agent.
  const nextAgent = research.target?.agentId ?? OMNI.id;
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
        agentMode={research.composerMode}
      />
    </TooltipProvider>
  );
}

const chip = () => screen.queryByTestId("composer-mode-chip");
const exitButton = () => screen.getByRole("button", { name: "Stop using Research" });

describe("the mode chip", () => {
  it("appears right of + once the answer to /research settles", () => {
    const { rerender } = render(<Shell messages={[ASKED, msg("temp-a2", "ai")]} busy />);
    // While it runs, a message typed is queued for the conversation's agent: no chip.
    expect(chip()).toBeNull();
    expect(screen.getByTestId("next-agent")).toHaveTextContent("omni");

    rerender(<Shell messages={[ASKED, ANSWERED]} />);
    const shown = chip();
    expect(shown).not.toBeNull();
    expect(shown).toHaveTextContent("Research");
    expect(shown).toHaveAttribute("data-command", "research");
    expect(shown).toHaveAttribute("data-agent-id", "research-1");
    // In the bottom row, straight after the + button.
    const plus = screen.getByRole("button", { name: "Add files and more" });
    expect(plus.nextElementSibling).toBe(shown);
    expect(screen.getByPlaceholderText("Ask for changes to the report...")).toBeInTheDocument();
    expect(screen.getByTestId("next-agent")).toHaveTextContent("research-1");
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
    const textarea = screen.getByPlaceholderText("Ask for changes to the report...");
    fireEvent.keyDown(textarea, { key: "Backspace" });
    expect(exitButton()).toBeInTheDocument();

    fireEvent.change(textarea, { target: { value: "" } });
    await act(async () => fireEvent.keyDown(textarea, { key: "Backspace" }));
    await waitFor(() => expect(chip()).toBeNull());
    expect(screen.getByTestId("next-agent")).toHaveTextContent("omni");
  });

  it("comes back for the next research after the user left", async () => {
    const { rerender } = render(<Shell messages={[ASKED, ANSWERED]} />);
    await act(async () => fireEvent.click(exitButton()));
    const again = msg("a3", "ai", { agentId: "research-1", agentName: "Deep research", rawEvents: REPORT_EVENTS } as never);
    rerender(<Shell messages={[ASKED, ANSWERED, msg("u3", "user", { command: { name: "research" } }), again]} />);
    expect(exitButton()).toBeInTheDocument();
  });
});
