/**
 * Which versions of a page a conversation has, read from its answers' own
 * cards (`PAGE_READY`): there is no list to ask the server for. Pure.
 */
import { livePageVersionOf } from "@/features/inference";
import type { LivePageVersion, MessageOut, RunTimeline } from "@/shared/lib/types";

const NONE: readonly LivePageVersion[] = [];

/** By the answer's event log, which is a new array whenever the bridge sends new state. */
const stored = new WeakMap<object, readonly LivePageVersion[]>();

function storedVersions(message: MessageOut): readonly LivePageVersion[] {
  const events = message.rawEvents;
  if (!Array.isArray(events)) return NONE;
  let versions = stored.get(events);
  if (!versions) {
    versions = events.flatMap((event) => livePageVersionOf(event) ?? []);
    stored.set(events, versions);
  }
  return versions;
}

const liveVersions = (timeline: RunTimeline): readonly LivePageVersion[] =>
  timeline.blocks.flatMap((block) => (block.kind === "live_page" && block.ready ? [block.ready] : []));

/** Every version in the answers of the branch, oldest first; the live answer's from its run. */
export function pageVersions(
  messages: readonly MessageOut[],
  live: { messageId: string | null; timeline: RunTimeline | null },
): LivePageVersion[] {
  const byId = new Map<string, LivePageVersion>();
  const add = (version: LivePageVersion) => byId.set(version.versionId, version);
  for (const message of messages) {
    if (message.sender !== "ai") continue;
    storedVersions(message).forEach(add);
    if (live.timeline && message.id === live.messageId) liveVersions(live.timeline).forEach(add);
  }
  return [...byId.values()];
}

/** The versions of the same page, newest first. */
export const versionsOfPage = (versions: readonly LivePageVersion[], folder: string): LivePageVersion[] =>
  versions.filter((one) => one.folder === folder).sort((a, b) => b.version - a.version);

/** Whether a newer version of the same page exists. */
export const hasLaterVersion = (versions: readonly LivePageVersion[], page: LivePageVersion): boolean =>
  versions.some((one) => one.folder === page.folder && one.version > page.version);
