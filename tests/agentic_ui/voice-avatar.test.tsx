// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { VoiceAvatarBody } from "@/features/voice/components/VoiceAvatarBody";
import { VoiceFaceSwitch } from "@/features/voice/components/VoiceFaceSwitch";
import { loadAvatarSpace } from "@/features/voice/lib/loadAvatarSpace";
import { avatarStateForVoice } from "@/features/voice/lib/voiceAvatar";
import { TooltipProvider } from "@/shared/ui/tooltip";

/**
 * The avatar as voice mode's face: what the live session tells it. The 3D
 * stage needs WebGL, which tests do not have, so a stand-in records the calls.
 */
const stage = vi.hoisted(() => ({ made: 0, broken: false, calls: [] as [string, ...unknown[]][] }));
vi.mock("@/features/avatar/lib/engine/stage", () => ({
  portraits: () => ({}),
  Stage: class {
    sounds = { on: false };
    cover = 0;
    constructor() {
      if (stage.broken) throw new Error("no WebGL");
      stage.made += 1;
      return new Proxy(this, {
        get: (own, name) =>
          name in own
            ? Reflect.get(own, name)
            : (...args: unknown[]) => {
                stage.calls.push([String(name), ...args]);
                return name === "character" ? Promise.resolve() : undefined;
              },
      });
    }
  },
}));

const network = vi.hoisted(() => ({ down: false }));
vi.mock("@/features/voice/lib/loadAvatarSpace", async (original) => {
  const real = await original<typeof import("@/features/voice/lib/loadAvatarSpace")>();
  return {
    loadAvatarSpace: () =>
      network.down ? Promise.reject(new Error("offline")) : real.loadAvatarSpace(),
  };
});

const called = (name: string) => stage.calls.filter(([n]) => n === name).map(([, arg]) => arg);
const body = (over: Partial<Parameters<typeof VoiceAvatarBody>[0]> = {}) => (
  <TooltipProvider>
    <VoiceAvatarBody
      status="listening"
      muted={false}
      micStream={null}
      replyStream={null}
      readCaption={() => null}
      heard={null}
      bar={null}
      {...over}
    />
  </TooltipProvider>
);

// Its chunk brings three.js: loaded once, outside any test's own time.
beforeAll(async () => {
  await loadAvatarSpace();
}, 60_000);
beforeEach(() => {
  localStorage.clear();
  Object.assign(stage, { made: 0, broken: false, calls: [] });
});
afterEach(cleanup);

describe("avatarStateForVoice", () => {
  it.each([
    ["connecting", false, "waking"],
    ["listening", false, "listening"],
    ["listening", true, "idle"],
    ["thinking", false, "thinking"],
    ["thinking", true, "thinking"],
    ["speaking", true, "speaking"],
    ["error", false, "sad"],
    ["closed", false, "idle"],
  ] as const)("%s (muted: %s) → %s", (status, muted, state) => {
    expect(avatarStateForVoice(status, muted)).toBe(state);
  });
});

describe("the Voice / Avatar switch", () => {
  it("says which face is on and asks for the other", () => {
    const onChange = vi.fn();
    render(<VoiceFaceSwitch face="voice" onChange={onChange} />);
    fireEvent.click(screen.getByText("Avatar"));
    expect(onChange).toHaveBeenCalledWith("avatar");
  });
});

describe("the avatar in a call", () => {
  it("follows the session, on one stage, and gives it back at the end", async () => {
    const view = render(body());
    await screen.findByRole("img", { name: "Auri in its space" });
    view.rerender(body({ status: "thinking", heard: "Tell me about the sea" }));
    expect(screen.getByText("Tell me about the sea")).toBeTruthy();
    view.rerender(body({ status: "speaking" }));
    expect(called("setState")).toEqual(
      expect.arrayContaining(["listening", "thinking", "speaking"]),
    );
    expect(stage.made).toBe(1);
    view.unmount();
    expect(called("dispose")).toHaveLength(1);
  });

  it("shows the words being said, the rest still to come", async () => {
    render(
      body({ status: "speaking", readCaption: () => ({ text: "The sea is big.", shown: 7 }) }),
    );
    await screen.findByRole("img", { name: "Auri in its space" });
    const rest = await screen.findByText("is big.");
    expect(rest.className).toContain("invisible");
  });

  it("remembers who is on stage", async () => {
    render(body());
    await screen.findByRole("img", { name: "Auri in its space" });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Character: Auri. Change it" })));
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Gala" })));
    expect(called("character")).toContain("gala");
    expect(JSON.parse(localStorage.getItem("mx_avatar")!).character).toBe("gala");
    // no room beside the one on stage: the menu went away to show it
    expect(screen.queryByRole("radio", { name: "Gala" })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Character: Gala. Change it" })));
    // the arrows choose the next one, as in any radio group
    await act(async () => fireEvent.keyDown(screen.getByRole("radio", { name: "Gala" }), { key: "ArrowRight" }));
    expect(screen.getByRole("radio", { name: "Pino" }).getAttribute("aria-checked")).toBe("true");
  });

  it("can be asked for again when it did not arrive", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    network.down = true;
    render(body());
    const again = await screen.findByRole("button", { name: "Try again" });
    network.down = false;
    fireEvent.click(again);
    expect(await screen.findByRole("img", { name: "Auri in its space" })).toBeTruthy();
    vi.restoreAllMocks();
  });

  it("shows a picture where there is no 3D", async () => {
    stage.broken = true;
    render(body());
    expect(await screen.findByText(/can't show 3D/)).toBeTruthy();
    expect(screen.getByAltText("Auri")).toBeTruthy();
  });
});
