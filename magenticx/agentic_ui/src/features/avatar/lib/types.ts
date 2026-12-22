/** What the avatar feature keeps and passes around, outside the 3D engine. */
import type { CharacterId } from "@/features/avatar/lib/engine/fluffs";
import type { Placed, SpaceId } from "@/features/avatar/lib/engine/spaces";
import type { Look } from "@/features/avatar/lib/engine/wardrobe";

/** The user's choices, kept in this browser (avatarStorage.ts). */
export type AvatarSettings = {
  character: CharacterId;
  space: SpaceId;
  /** The space's own small noises; off until asked for. */
  sound: boolean;
  /** What each character wears. */
  looks: Partial<Record<CharacterId, Look>>;
  /** The spaces the user arranged; the others keep the arrangement they come with. */
  layouts: Partial<Record<SpaceId, Placed[]>>;
};

/** The words in the cloud over its head: the whole sentence, and how much of it is said by now. */
export type Saying = { text: string; shown: number };
