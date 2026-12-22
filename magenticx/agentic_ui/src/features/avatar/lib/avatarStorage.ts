/**
 * Per-browser memory for the avatar: who it is, what it wears, where it lives
 * and how the user arranged its spaces.
 *
 * One entry in localStorage, nothing user-identifying: names from fixed lists
 * and positions on the floor. Read back field by field, since storage can hold
 * an older shape or anything else: what is not recognised falls back to its
 * default, and a space never holds more things than the engine draws.
 */
import { CHARACTERS, type CharacterId } from "@/features/avatar/lib/engine/avatar";
import { isItem } from "@/features/avatar/lib/engine/items";
import { FLOOR, SPACE_IDS, type Placed, type SpaceId } from "@/features/avatar/lib/engine/spaces";
import { GLASSES, HATS, PLAIN, type Look } from "@/features/avatar/lib/engine/wardrobe";
import { MAX_ITEMS } from "@/features/avatar/lib/engine/world";
import type { AvatarSettings } from "@/features/avatar/lib/types";

const STORAGE_KEY = "mx_avatar";

export const DEFAULT_AVATAR_SETTINGS: AvatarSettings = {
  character: "nubo",
  space: "study",
  sound: false,
  looks: {},
  layouts: {},
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (list as readonly string[]).includes(value);
const within = (value: unknown, low: number, high: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= low && value <= high;

function readLook(value: unknown): Look {
  if (!isRecord(value)) return PLAIN;
  return {
    hat: oneOf(HATS, value.hat) ? value.hat : PLAIN.hat,
    glasses: oneOf(GLASSES, value.glasses) ? value.glasses : PLAIN.glasses,
    color: Number.isInteger(value.color) && within(value.color, 0, 9) ? value.color : PLAIN.color,
  };
}

function readLayout(value: unknown): Placed[] | null {
  if (!Array.isArray(value)) return null;
  const out: Placed[] = [];
  for (const entry of value.slice(0, MAX_ITEMS)) {
    if (!isRecord(entry) || typeof entry.kind !== "string" || !isItem(entry.kind)) continue;
    if (!within(entry.x, -FLOOR, FLOOR) || !within(entry.z, -FLOOR, FLOOR)) continue;
    out.push({
      kind: entry.kind,
      x: entry.x,
      z: entry.z,
      ...(within(entry.turn, -100, 100) ? { turn: entry.turn } : {}),
      ...(within(entry.size, 0.2, 4) ? { size: entry.size } : {}),
    });
  }
  return out;
}

/** The stored choices, each checked; the defaults where there is none. */
export function loadAvatarSettings(): AvatarSettings {
  let stored: unknown = null;
  try {
    stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
  } catch {
    // unreadable or unavailable: the defaults
  }
  if (!isRecord(stored)) return DEFAULT_AVATAR_SETTINGS;
  const looks: AvatarSettings["looks"] = {};
  const layouts: AvatarSettings["layouts"] = {};
  if (isRecord(stored.looks)) {
    for (const id of CHARACTERS) if (id in stored.looks) looks[id] = readLook(stored.looks[id]);
  }
  if (isRecord(stored.layouts)) {
    for (const id of SPACE_IDS) {
      const layout = readLayout(stored.layouts[id]);
      if (layout) layouts[id] = layout;
    }
  }
  return {
    character: oneOf<CharacterId>(CHARACTERS, stored.character)
      ? stored.character
      : DEFAULT_AVATAR_SETTINGS.character,
    space: oneOf<SpaceId>(SPACE_IDS, stored.space) ? stored.space : DEFAULT_AVATAR_SETTINGS.space,
    sound: stored.sound === true,
    looks,
    layouts,
  };
}

export function saveAvatarSettings(settings: AvatarSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // localStorage unavailable or full: the choice still holds for this document
  }
}
