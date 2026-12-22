/**
 * The avatar's files, as hashed URLs: the models are fetched when a character
 * first appears, the pictures when a menu shows them. Nothing here is in the
 * first download. The models are made in Blender (see
 * docs/development/avatar.md); no image or script is inside them.
 */
import type { CharacterId } from "@/features/avatar/lib/engine/avatar";
import type { SpaceId, Time } from "@/features/avatar/lib/engine/spaces";
import lumoModel from "@/features/avatar/models/lumo.glb?url";
import nuboModel from "@/features/avatar/models/nubo.glb?url";
import petroModel from "@/features/avatar/models/petro.glb?url";
import umbroModel from "@/features/avatar/models/umbro.glb?url";
import lumoPicture from "@/features/avatar/pictures/lumo.webp";
import nuboPicture from "@/features/avatar/pictures/nubo.webp";
import petroPicture from "@/features/avatar/pictures/petro.webp";
import umbroPicture from "@/features/avatar/pictures/umbro.webp";

export const CHARACTER_MODELS: Record<CharacterId, string> = {
  nubo: nuboModel,
  umbro: umbroModel,
  petro: petroModel,
  lumo: lumoModel,
};

export const CHARACTER_PICTURES: Record<CharacterId, string> = {
  nubo: nuboPicture,
  umbro: umbroPicture,
  petro: petroPicture,
  lumo: lumoPicture,
};

/** Their names: names, so the same in every language. */
export const CHARACTER_NAMES: Record<CharacterId, string> = {
  nubo: "Nubo",
  umbro: "Umbro",
  petro: "Petro",
  lumo: "Lumo",
};

const SPACE_FILES = import.meta.glob<string>("../pictures/spaces/*.webp", {
  eager: true,
  import: "default",
  query: "?url",
});

/** A space as it looks by day or by night, for the menu. */
export const spacePicture = (space: SpaceId, time: Time): string =>
  SPACE_FILES[`../pictures/spaces/${space}-${time}.webp`];
