// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChatInputBar, type ChatInputBarProps } from "@/features/chat/components/ChatInputBar";
import { AIActionBar } from "@/features/chat/components/message_parts/ActionBars";
import { MessageContent } from "@/features/chat/components/message_parts/Content";
import { RunBlockContext } from "@/features/chat/lib/runBlockContext";
import { describeProviderBlock } from "@/shared/lib/providers";
import type { MessageOut } from "@/shared/lib/types";
import { ProviderBlockBanner } from "@/shared/ui/provider-block-banner";
import { Textarea } from "@/shared/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/**
 * An agent its providers can't run (plan 47) can't start a run from anywhere:
 * Send and Enter, dictation, voice mode, Try again and an edit's Send are all
 * disabled with the same "what to do" hint, while typing stays allowed. The
 * banner shows the mark of every provider the agent needs.
 */

const NAMES = [
  { id: "openai", name: "OpenAI" },
  { id: "anthropic", name: "Anthropic" },
  { id: "google", name: "Google" },
];
const REASON = "Turn on OpenAI in Settings → Providers";

afterEach(() => {
  useWorkspaceStore.setState({ agents: [], selectedAgent: "" });
});

describe("the block's words", () => {
  it("carries every provider it names and the hint a disabled control shows", () => {
    const one = describeProviderBlock({ code: "provider_inactive", providers: ["openai"], agentId: "a" }, NAMES);
    expect(one.providers).toEqual(["openai"]);
    expect(one.action).toBe(REASON);

    const two = describeProviderBlock(
      { code: "provider_inactive", providers: ["openai", "anthropic"], agentId: "a" },
      NAMES,
    );
    expect(two.providers).toEqual(["openai", "anthropic"]);
    expect(two.title).toBe("OpenAI and Anthropic are off. Turn them on or pick another model.");
    expect(two.action).toBe("Turn on OpenAI and Anthropic in Settings → Providers");

    const rejected = describeProviderBlock({ code: "provider_key_invalid", providers: ["google"], agentId: "a" }, NAMES);
    expect(rejected.action).toBe("Replace the Google key in Settings → Providers");

    const none = describeProviderBlock({ code: "provider_key_missing", providers: [], agentId: null }, NAMES);
    expect(none.providers).toEqual([]);
    expect(none.action).toBe("Turn on a provider in Settings → Providers");
  });
});

describe("the provider banner", () => {
  const banner = (providers: string[]) =>
    render(
      <ProviderBlockBanner
        block={{ title: "Off.", description: "Turn it on.", providers, action: REASON }}
        onOpenProviders={vi.fn()}
        onChooseModel={vi.fn()}
      />,
    );

  it("leads with the mark of the one provider the agent needs", () => {
    banner(["openai"]);
    const fan = screen.getByTestId("provider-fan");
    expect(fan.querySelectorAll("[data-fan-card]")).toHaveLength(1);
    expect(fan.querySelector('[data-provider-logo="openai"]')).not.toBeNull();
  });

  it("fans several providers like cards, the first on top", () => {
    banner(["openai", "anthropic", "google"]);
    const cards = [...screen.getByTestId("provider-fan").querySelectorAll<HTMLElement>("[data-fan-card]")];
    expect(cards.map((card) => card.dataset.fanCard)).toEqual(["openai", "anthropic", "google"]);
    const z = cards.map((card) => Number(card.style.zIndex));
    expect(z[0]).toBeGreaterThan(z[1]);
    expect(z[1]).toBeGreaterThan(z[2]);
    expect(cards[1].style.transform).toMatch(/rotate/);
    expect(screen.queryByTestId("provider-fan-more")).toBeNull();
  });

  it("shows at most four cards, then +N", () => {
    banner(["openai", "anthropic", "google", "xai", "endpoint:vllm", "endpoint:other"]);
    expect(screen.getByTestId("provider-fan").querySelectorAll("[data-fan-card]")).toHaveLength(4);
    expect(screen.getByTestId("provider-fan-more").textContent).toBe("+2");
  });

  it("shows a plain off mark when no provider is named", () => {
    banner([]);
    expect(screen.queryByTestId("provider-fan")).toBeNull();
    expect(screen.getByTestId("provider-block-banner").textContent).toContain("Off.");
  });
});

const aiMessage = { id: "m1", sender: "ai", content: "Hi", created_at: new Date(0) } as MessageOut;
const userMessage = { id: "u1", sender: "user", content: "Hello", created_at: new Date(0) } as MessageOut;

const blocked = (reason: string | null, children: ReactNode) => (
  <TooltipProvider>
    <RunBlockContext.Provider value={reason}>{children}</RunBlockContext.Provider>
  </TooltipProvider>
);

describe("Try again on a blocked agent", () => {
  it("is aria-disabled, says what to do, and retries nothing", () => {
    const onRetryMessage = vi.fn();
    render(
      blocked(
        REASON,
        <AIActionBar
          message={aiMessage}
          copiedId={null}
          onCopy={() => {}}
          onLike={() => {}}
          onDislike={() => {}}
          onRetryMessage={onRetryMessage}
        />,
      ),
    );
    const retry = screen.getByRole("button", { name: `Try again: ${REASON}` });
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(retry);
    expect(onRetryMessage).not.toHaveBeenCalled();
  });

  it("works as before when nothing blocks", () => {
    const onRetryMessage = vi.fn();
    render(
      blocked(
        null,
        <AIActionBar
          message={aiMessage}
          copiedId={null}
          onCopy={() => {}}
          onLike={() => {}}
          onDislike={() => {}}
          onRetryMessage={onRetryMessage}
        />,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetryMessage).toHaveBeenCalledWith(aiMessage);
  });
});

describe("editing a message for a blocked agent", () => {
  it("keeps the edit open on Enter instead of sending it", () => {
    const onSubmitEdit = vi.fn();
    render(
      blocked(
        REASON,
        <MessageContent message={userMessage} isEditing editingDraft="Hello again" onSubmitEdit={onSubmitEdit} />,
      ),
    );
    fireEvent.keyDown(screen.getByLabelText("Edit your message"), { key: "Enter" });
    expect(onSubmitEdit).not.toHaveBeenCalled();
  });

  it("sends on Enter when nothing blocks", () => {
    const onSubmitEdit = vi.fn();
    render(
      blocked(
        null,
        <MessageContent message={userMessage} isEditing editingDraft="Hello again" onSubmitEdit={onSubmitEdit} />,
      ),
    );
    fireEvent.keyDown(screen.getByLabelText("Edit your message"), { key: "Enter" });
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
  });
});

function Composer(props: Partial<ChatInputBarProps> & { initial?: string }) {
  const [draft, setDraft] = useState(props.initial ?? "");
  return (
    <TooltipProvider>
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
        {...props}
      />
    </TooltipProvider>
  );
}

describe("the composer for a blocked agent", () => {
  it("keeps typing but sends nothing, by button or Enter, and says why", () => {
    const handleSendMessage = vi.fn();
    render(<Composer initial="Hello" sendBlockedReason={REASON} handleSendMessage={handleSendMessage} />);
    const textarea = screen.getByPlaceholderText("Type a message...");
    fireEvent.change(textarea, { target: { value: "Hello there" } });
    expect((textarea as HTMLTextAreaElement).value).toBe("Hello there");

    fireEvent.keyDown(textarea, { key: "Enter" });
    const send = screen.getByRole("button", { name: `Send message: ${REASON}` });
    expect(send.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(send);
    expect(handleSendMessage).not.toHaveBeenCalled();
  });

  it("disables dictation and voice mode with the hint, and Alt+J's signal starts nothing", () => {
    const onVoiceMode = vi.fn();
    const onDictationStatusChange = vi.fn();
    const { rerender } = render(
      <Composer
        voiceUnavailableReason={REASON}
        dictationUnavailableReason={REASON}
        onVoiceMode={onVoiceMode}
        onDictationStatusChange={onDictationStatusChange}
        dictationRequestSignal={0}
      />,
    );
    const mic = screen.getByRole("button", { name: `Start voice dictation: ${REASON}` });
    expect(mic.getAttribute("aria-disabled")).toBe("true");
    const voice = screen.getByRole("button", { name: `Voice mode: ${REASON}` });
    expect(voice.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(voice);
    fireEvent.click(mic);
    expect(onVoiceMode).not.toHaveBeenCalled();

    // The keyboard shortcut asks through the signal: it is consumed, nothing records.
    rerender(
      <Composer
        voiceUnavailableReason={REASON}
        dictationUnavailableReason={REASON}
        onVoiceMode={onVoiceMode}
        onDictationStatusChange={onDictationStatusChange}
        dictationRequestSignal={1}
      />,
    );
    expect(onDictationStatusChange).not.toHaveBeenCalledWith("recording");
  });

  it("sends as before when nothing blocks", () => {
    const handleSendMessage = vi.fn();
    render(<Composer initial="Hello" handleSendMessage={handleSendMessage} />);
    const send = screen.getByRole("button", { name: "Send message" });
    expect(send.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(send);
    expect(handleSendMessage).toHaveBeenCalledTimes(1);
    expect(within(document.body).queryByText(REASON)).toBeNull();
  });
});
