// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDraftAutosave } from "@/features/agents/hooks/useDraftAutosave";
import { AGENT_TEMPLATES } from "@/features/agents/lib/agentTemplates";
import {
  draftStorageKey,
  readStoredDraft,
  writeStoredDraft,
} from "@/features/agents/lib/draftStorage";
import type { AgentDraft } from "@/shared/lib/types";

/**
 * The new-agent autosave: an untouched draft (a starter template opened and
 * left) stores nothing, an edit is stored, and edits undone back to the start
 * take the stored copy with them — but never one an earlier visit left.
 */
const KEY = draftStorageKey("u1", null);
const template = AGENT_TEMPLATES[0].draft("m");
const edited: AgentDraft = { ...template, name: "Changed" };

type Props = { draft: AgentDraft; dirty: boolean; mcpPicks?: Record<string, boolean> };
const mount = (initial: Props, offerStored = false) =>
  renderHook(
    ({ draft, dirty, mcpPicks }: Props) =>
      useDraftAutosave({
        userId: "u1",
        agentId: null,
        draft,
        mcpPicks,
        dirty,
        initial: template,
        offerStored,
      }),
    { initialProps: initial },
  );

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe("autosave of a new agent", () => {
  it("stores nothing for a template opened and left untouched", () => {
    mount({ draft: template, dirty: false });
    act(() => vi.advanceTimersByTime(5000));
    expect(readStoredDraft(KEY)).toBeNull();
  });

  it("stores an edit, and forgets it when the edit is undone", () => {
    const hook = mount({ draft: template, dirty: false });
    hook.rerender({ draft: edited, dirty: true });
    act(() => vi.advanceTimersByTime(1000));
    expect(readStoredDraft(KEY)?.draft.name).toBe("Changed");

    hook.rerender({ draft: template, dirty: false });
    expect(readStoredDraft(KEY)).toBeNull();
  });

  it("stores the Tools tab's MCP picks with the draft", () => {
    const hook = mount({ draft: template, dirty: false });
    hook.rerender({ draft: template, dirty: true, mcpPicks: { "r-mine/search": true } });
    act(() => vi.advanceTimersByTime(1000));
    expect(readStoredDraft(KEY)?.mcpPicks).toEqual({ "r-mine/search": true });
  });

  it("offers a leftover whose only change is its tool picks", () => {
    writeStoredDraft(KEY, template, 1234, { "r-mine/search": true });
    const hook = mount({ draft: template, dirty: false }, true);
    expect(hook.result.current.offer?.mcpPicks).toEqual({ "r-mine/search": true });
  });

  it("reads an entry without picks, or with malformed ones, as no picks", () => {
    window.localStorage.setItem(KEY, JSON.stringify({ savedAt: 1, draft: edited }));
    expect(readStoredDraft(KEY)?.mcpPicks).toEqual({});
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ savedAt: 1, draft: edited, mcpPicks: { "r-mine/search": "yes", write_file: true, "r-mine/fetch": false } }),
    );
    expect(readStoredDraft(KEY)?.mcpPicks).toEqual({ "r-mine/fetch": false });
  });

  it("leaves an earlier visit's leftover alone while nothing is changed", () => {
    writeStoredDraft(KEY, { ...template, name: "From before" });
    mount({ draft: template, dirty: false });
    act(() => vi.advanceTimersByTime(5000));
    expect(readStoredDraft(KEY)?.draft.name).toBe("From before");
  });
});
