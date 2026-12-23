import { useEffect, useState } from "react";

import { itemDef, ITEM_KINDS } from "@/features/avatar/lib/engine/items";
import { portraits } from "@/features/avatar/lib/engine/stage";
import { buildGlasses, buildHat, GLASSES, HATS } from "@/features/avatar/lib/engine/wardrobe";

/** Glasses for a picture are made to these measures: how far apart the eyes are, and how tall. */
const PORTRAIT_EYES = [0.24, 0.16] as const;

/**
 * Small pictures of the clothes and the things, for the menus: drawn once from
 * the engine's own models the first time a menu that needs them opens, so
 * there are no image files to keep in step with them. They come one by one.
 */
export function useStageArt(wanted: boolean): Record<string, string> {
  const [art, setArt] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!wanted) return;
    let gone = false;
    portraits(
      {
        ...Object.fromEntries(HATS.map((id) => [`hat-${id}`, () => buildHat(id)])),
        ...Object.fromEntries(
          GLASSES.map((id) => [`glasses-${id}`, () => buildGlasses(id, ...PORTRAIT_EYES)]),
        ),
        ...Object.fromEntries(
          ITEM_KINDS.map((kind) => [
            kind,
            () => {
              const made = itemDef(kind).make();
              made.tick?.(0.5, 1);
              return made.root;
            },
          ]),
        ),
      },
      (id, url) => setArt((before) => ({ ...before, [id]: url })),
      () => gone,
    ).catch(() => undefined); // without 3D the menus have only their words
    return () => {
      gone = true;
    };
  }, [wanted]);
  return art;
}
