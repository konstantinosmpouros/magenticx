import { useMemo, useRef } from "react";

import type { LivePageVersion, MessageOut, RunTimeline } from "@/shared/lib/types";

import { pageVersions } from "../lib/pageVersions";

/**
 * Every page version on the branch on screen. The same array until a version
 * comes or goes: the live answer changes with every token, and each card reads
 * this list.
 */
export function useConversationPages(
  messages: readonly MessageOut[],
  liveMessageId: string | null,
  liveTimeline: RunTimeline | null,
): readonly LivePageVersion[] {
  const found = useMemo(
    () => pageVersions(messages, { messageId: liveMessageId, timeline: liveTimeline }),
    [messages, liveMessageId, liveTimeline],
  );
  const last = useRef<readonly LivePageVersion[]>(found);
  if (found.length !== last.current.length || found.some((one, index) => one.versionId !== last.current[index].versionId)) {
    last.current = found;
  }
  return last.current;
}
