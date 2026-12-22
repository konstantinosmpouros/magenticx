/**
 * Voice mode's second face: the character of features/avatar, driven by the
 * live session. Its mouth follows the reply, its ears the microphone, and the
 * cloud over its head the words being said.
 *
 * The space and three.js are a chunk of their own, fetched the first time
 * someone turns to it (`loadAvatarSpace`, also called as the pointer reaches
 * the switch). If the chunk does not arrive, the section says so and offers to
 * try again; the call goes on.
 */
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type RefObject,
} from "react";
import { useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";

import { useSpokenCaption } from "@/features/voice/hooks/useSpokenCaption";
import { useVoiceLevel } from "@/features/voice/hooks/useVoiceLevel";
import type { Caption } from "@/features/voice/lib/captions";
import { loadAvatarSpace } from "@/features/voice/lib/loadAvatarSpace";
import { avatarStateForVoice } from "@/features/voice/lib/voiceAvatar";
import type { VoiceModeStatus } from "@/shared/lib/types";
import { SectionBoundary } from "@/shared/ui/SectionBoundary";

type VoiceAvatarBodyProps = {
  status: VoiceModeStatus;
  muted: boolean;
  micStream: MediaStream | null;
  replyStream: MediaStream | null;
  /** The words being said right now, read a few times a second. */
  readCaption: () => Caption | null;
  /** What the user last said, as it was understood. */
  heard: string | null;
  /** The voice bar, which stands over the foot of the space. */
  bar: HTMLElement | null;
};

export function VoiceAvatarBody(props: VoiceAvatarBodyProps) {
  const { status, muted, micStream, replyStream, readCaption, heard, bar } = props;
  const { t } = useTranslation("voice");
  const calm = useReducedMotion() ?? false;
  const level = useRef<number | null>(null);
  const onLevel = useCallback((value: number | null) => {
    level.current = value;
  }, []);
  useVoiceLevel({ status, muted, micStream, replyStream, onLevel, enabled: !calm });
  const saying = useSpokenCaption(readCaption, status === "speaking");

  const rootRef = useRef<HTMLDivElement>(null);
  const under = useCoverFrom(rootRef, bar);
  return (
    <div ref={rootRef} className="absolute inset-0 bg-background">
      <SectionBoundary label={t("face.avatar")}>
        <LoadedSpace
          state={avatarStateForVoice(status, muted)}
          level={level}
          saying={saying}
          heard={heard}
          under={under}
        />
      </SectionBoundary>
    </div>
  );
}

/**
 * The space, once its chunk is here. `lazy` keeps a failed load for good, so
 * each mount gets its own and the section's "Try again" asks for the chunk
 * anew. (Chromium itself remembers a file that failed until the page reloads.)
 */
function LoadedSpace(
  props: ComponentProps<Awaited<ReturnType<typeof loadAvatarSpace>>["default"]>,
) {
  const [AvatarSpace] = useState(() => lazy(loadAvatarSpace));
  return (
    <Suspense fallback={null}>
      <AvatarSpace {...props} />
    </Suspense>
  );
}

/** How much of `root`'s foot is under `bar` and what is below it, in pixels, kept up to date. */
function useCoverFrom(root: RefObject<HTMLElement | null>, bar: HTMLElement | null): number {
  const [cover, setCover] = useState(0);
  useEffect(() => {
    const area = root.current;
    if (!area || !bar) return;
    // offsetTop: where the bar rests, not where an entrance animation has it now.
    const read = () => setCover(Math.max(0, area.clientHeight - bar.offsetTop));
    const watch = new ResizeObserver(read);
    watch.observe(area);
    watch.observe(bar);
    read();
    return () => watch.disconnect();
  }, [root, bar]);
  return cover;
}
