// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AutomationsPage from "@/features/automations/components/AutomationsPage";
import { createShortcutHandlers } from "@/features/chat/handlers/shortcuts";
import { runActiveUiDismissal, type DismissActiveUiCtx } from "@/features/chat/handlers/ui";
import { dismissTopModalShell, pushModalShell } from "@/shared/lib/modalStack";
import type { Agent } from "@/shared/lib/types";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { mockScheduleActions } from "./scheduleFixture";

/**
 * The one Esc rule (plan 50, fix 8; `shared/lib/shortcuts.ts` "ui.escape").
 *
 * Pinned: Esc closes only the top-most overlay — the image preview, a file
 * preview (side panel), Settings and the other modal shells (topmost first),
 * a dialog on a page — and a routed page (Automations here; the Agents pages
 * in agents-section.test.tsx) is never closed by it: no page takes the key,
 * and with nothing open the app-wide dismissal only blurs the focused control.
 */

const SLOW_UI_MS = 4000;

const press = () => {
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event;
};

function renderAutomations() {
  const handlers = {
    onCreate: vi.fn(),
    actions: mockScheduleActions(),
    onOpenResult: vi.fn(),
    onAreaChange: vi.fn(),
    onNewWorkflow: vi.fn(),
    onOpenWorkflow: vi.fn(),
  };
  render(
    <SidebarProvider>
      <AutomationsPage items={[]} loading={false} error={null} agents={[] as unknown as Agent[]} {...handlers} />
    </SidebarProvider>,
  );
  return handlers;
}

const closedCtx = (over: Partial<DismissActiveUiCtx> = {}): DismissActiveUiCtx => ({
  isSearchOpen: false,
  selectedFilePreview: null,
  selectedImage: null,
  dictationStatus: "idle",
  isReportDialogOpen: false,
  shareTargetMessage: null,
  showUserProfile: false,
  showShortcutsPanel: false,
  showHelpPanel: false,
  isAgentPickerOpen: false,
  isHeaderActionMenuOpen: false,
  isSidebarFloatingUiOpen: false,
  editingMessageId: null,
  closeSearchPanel: vi.fn(),
  closeFilePreview: vi.fn(),
  closeImagePreview: vi.fn(),
  cancelDictation: vi.fn(),
  closeReportDialog: vi.fn(),
  closeShareDialog: vi.fn(),
  closeProfilePanel: vi.fn(),
  closeShortcutsPanel: vi.fn(),
  closeHelpPanel: vi.fn(),
  handleCancelEditMessage: vi.fn(),
  closeAgentPicker: vi.fn(),
  closeHeaderActionMenu: vi.fn(),
  dismissTopModal: vi.fn(() => false),
  dismissSidebarFloatingUi: vi.fn(),
  ...over,
});

/** Every close callback of a context, to check that none ran. */
const closers = (ctx: DismissActiveUiCtx) =>
  Object.entries(ctx).filter(([key, value]) => typeof value === "function" && key !== "dismissTopModal");

afterEach(() => vi.restoreAllMocks());

describe("Esc on the Automations page", () => {
  it("does nothing with no overlay open: the page stays and nobody takes the key", () => {
    const handlers = renderAutomations();
    const event = press();
    expect(event.defaultPrevented).toBe(false);
    expect(screen.getByRole("heading", { name: "Automations" })).toBeInTheDocument();
    const { actions, ...others } = handlers;
    for (const handler of Object.values({ ...others, ...actions })) expect(handler).not.toHaveBeenCalled();
  });

  it("closes the schedule panel on top, and only it", async () => {
    renderAutomations();
    fireEvent.click(screen.getByRole("button", { name: "New schedule" }));
    const dialog = await screen.findByRole("dialog", {}, { timeout: SLOW_UI_MS });
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), { timeout: SLOW_UI_MS });
    expect(screen.getByRole("heading", { name: "Automations" })).toBeInTheDocument();
  });
});

describe("the app-wide dismissal", () => {
  it("closes the image preview", () => {
    const ctx = closedCtx({ selectedImage: { src: "x" } });
    expect(runActiveUiDismissal(ctx)).toBe(true);
    expect(ctx.closeImagePreview).toHaveBeenCalledTimes(1);
  });

  it("closes a file preview (the side panel) before anything under it", () => {
    const ctx = closedCtx({ selectedFilePreview: { id: "f" }, selectedImage: { src: "x" } });
    expect(runActiveUiDismissal(ctx)).toBe(true);
    expect(ctx.closeFilePreview).toHaveBeenCalledTimes(1);
    expect(ctx.closeImagePreview).not.toHaveBeenCalled();
  });

  it("closes Settings (a modal shell), topmost first, one per press", () => {
    const closeSettings = vi.fn();
    const closeInstructions = vi.fn();
    const popSettings = pushModalShell(closeSettings);
    const popInstructions = pushModalShell(closeInstructions);
    try {
      const ctx = closedCtx({ dismissTopModal: dismissTopModalShell, showUserProfile: true });
      expect(runActiveUiDismissal(ctx)).toBe(true);
      expect(closeInstructions).toHaveBeenCalledTimes(1);
      expect(closeSettings).not.toHaveBeenCalled();
      expect(ctx.closeProfilePanel).not.toHaveBeenCalled();
    } finally {
      popInstructions();
      popSettings();
    }
  });

  it("with nothing open closes nothing and only blurs the focused control", () => {
    const ctx = closedCtx();
    expect(runActiveUiDismissal(ctx)).toBe(false);
    for (const [, close] of closers(ctx)) expect(close).not.toHaveBeenCalled();

    const button = document.createElement("button");
    document.body.appendChild(button);
    button.focus();
    const handlers = createShortcutHandlers({
      toggleSidebar: vi.fn(),
      openSearch: vi.fn(),
      focusComposer: vi.fn(),
      openAttachments: vi.fn(),
      startDictation: vi.fn(),
      triggerVoiceMode: vi.fn(),
      openAgentPicker: vi.fn(),
      togglePrivateMode: vi.fn(),
      openProfilePanel: vi.fn(),
      openShortcutsPanel: vi.fn(),
      startNewChat: vi.fn(),
      dismissActiveUi: () => runActiveUiDismissal(ctx),
    });
    handlers["ui.escape"]?.();
    expect(document.activeElement).not.toBe(button);
    button.remove();
  });
});
