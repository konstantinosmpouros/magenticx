import { useCallback, useEffect, useState } from "react";

import { loadAvatarSettings, saveAvatarSettings } from "@/features/avatar/lib/avatarStorage";
import type { AvatarSettings } from "@/features/avatar/lib/types";
import { PLAIN, type Look } from "@/features/avatar/lib/engine/wardrobe";
import type { Placed, SpaceId } from "@/features/avatar/lib/engine/spaces";

/** The user's avatar as they left it, saved in this browser with every change. */
export function useAvatarSettings() {
  const [settings, setSettings] = useState<AvatarSettings>(loadAvatarSettings);
  useEffect(() => saveAvatarSettings(settings), [settings]);

  const change = useCallback(
    (next: Partial<AvatarSettings>) => setSettings((now) => ({ ...now, ...next })),
    [],
  );
  /** Put something on the character that is on stage. */
  const wear = useCallback(
    (part: Partial<Look>) =>
      setSettings((now) => ({
        ...now,
        looks: {
          ...now.looks,
          [now.character]: { ...PLAIN, ...now.looks[now.character], ...part },
        },
      })),
    [],
  );
  const arrange = useCallback(
    (space: SpaceId, layout: Placed[]) =>
      setSettings((now) => ({ ...now, layouts: { ...now.layouts, [space]: layout } })),
    [],
  );
  return { settings, look: settings.looks[settings.character] ?? PLAIN, change, wear, arrange };
}
