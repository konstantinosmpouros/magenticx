// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_AVATAR_SETTINGS,
  loadAvatarSettings,
  saveAvatarSettings,
} from "@/features/avatar/lib/avatarStorage";
import { MAX_ITEMS } from "@/features/avatar/lib/engine/world";
import { loadVoiceFace, saveVoiceFace } from "@/features/voice/lib/voiceFaceStorage";

/** What this browser remembers about the avatar: anything may be in storage, only known things come out. */

const KEY = "mx_avatar";
beforeEach(() => localStorage.clear());

describe("avatar settings", () => {
  it("come back as they were saved", () => {
    const settings = {
      ...DEFAULT_AVATAR_SETTINGS,
      character: "lumo" as const,
      space: "sea" as const,
      sound: true,
      looks: { lumo: { hat: "beanie" as const, glasses: "sun" as const, color: 2 } },
      layouts: { sea: [{ kind: "chest" as const, x: 1, z: -0.5, turn: 0.5 }], room: [] },
    };
    saveAvatarSettings(settings);
    expect(loadAvatarSettings()).toEqual(settings);
  });

  it.each(["", "not json", "null", "[]", "7"])("fall back to the defaults for %j", (raw) => {
    localStorage.setItem(KEY, raw);
    expect(loadAvatarSettings()).toEqual(DEFAULT_AVATAR_SETTINGS);
  });

  it("drop what they do not know, field by field", () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        character: "constructor",
        space: "beach",
        sound: "yes",
        looks: { nubo: { hat: "crown", glasses: "round", color: 99 }, stranger: {} },
        layouts: {
          room: [
            { kind: "sofa", x: 0, z: 0, size: 900 },
            { kind: "toString", x: 0, z: 0 },
            { kind: "lamp", x: 1e9, z: 0 },
            null,
          ],
          nowhere: [],
        },
      }),
    );
    expect(loadAvatarSettings()).toEqual({
      character: DEFAULT_AVATAR_SETTINGS.character,
      space: "beach",
      sound: false,
      looks: { nubo: { hat: "none", glasses: "round", color: 0 } },
      layouts: { room: [{ kind: "sofa", x: 0, z: 0 }] },
    });
  });

  it("never hold more things than a space takes", () => {
    const room = Array.from({ length: 500 }, () => ({ kind: "ball", x: 0, z: 0 }));
    localStorage.setItem(KEY, JSON.stringify({ layouts: { room } }));
    expect(loadAvatarSettings().layouts.room).toHaveLength(MAX_ITEMS);
  });
});

describe("voice mode's face", () => {
  it("is the pet until the avatar is chosen, and is remembered", () => {
    expect(loadVoiceFace()).toBe("voice");
    saveVoiceFace("avatar");
    expect(loadVoiceFace()).toBe("avatar");
    localStorage.setItem("mx_voice_face", "ghost");
    expect(loadVoiceFace()).toBe("voice");
  });

  it("works where storage does not", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(loadVoiceFace()).toBe("voice");
    expect(loadAvatarSettings()).toEqual(DEFAULT_AVATAR_SETTINGS);
    vi.restoreAllMocks();
  });
});
