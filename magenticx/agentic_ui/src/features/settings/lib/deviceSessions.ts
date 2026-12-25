/**
 * What kind of device a signed-in session is on, for Settings → Security →
 * Your devices, whose rows show a phone or a computer.
 */
import type { DeviceSession } from "@/shared/lib/types";

/** The systems a phone's (or tablet's) browser reports, with or without a version. */
const HANDHELD_SYSTEM = /^(android|ios|iphone|ipad)/i;

/** True for the phone app and for a browser on a phone; anything unknown counts as a computer. */
export const isPhoneSession = (session: Pick<DeviceSession, "kind" | "system">): boolean =>
  session.kind === "app" || HANDHELD_SYSTEM.test(session.system ?? "");
