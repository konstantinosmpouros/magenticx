/**
 * The avatar's pictures, as hashed URLs, fetched when a menu shows them:
 * nothing here is in the first download. The characters themselves have no
 * file (lib/engine/body.ts makes them); their portraits are our own renders.
 */
import type { CharacterId } from "@/features/avatar/lib/engine/fluffs";
import type { SpaceId, Time } from "@/features/avatar/lib/engine/spaces";

const PORTRAIT_FILES = import.meta.glob<string>("../pictures/*.webp", {
  eager: true,
  import: "default",
  query: "?url",
});

/** A character's portrait. */
export const characterPicture = (id: CharacterId): string =>
  PORTRAIT_FILES[`../pictures/${id}.webp`];

/** Its name: a name, so the same in every language. */
export const characterName = (id: CharacterId): string => id[0].toUpperCase() + id.slice(1);

const SPACE_FILES = import.meta.glob<string>("../pictures/spaces/*.webp", {
  eager: true,
  import: "default",
  query: "?url",
});

/** A space as it looks by day or by night, for the menu. */
export const spacePicture = (space: SpaceId, time: Time): string =>
  SPACE_FILES[`../pictures/spaces/${space}-${time}.webp`];
