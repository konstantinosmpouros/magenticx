/**
 * The browser's clock context for a run start: its IANA time zone and its
 * language tag.
 *
 * Every run start sends them (`api/inference.ts`, `api/agents.ts`) so the agent
 * knows the user's local date and time, not only UTC. Only the zone *name* and
 * the tag leave the browser — never the browser's clock, which the server does
 * not trust: the time is always the server's. A value the browser cannot give,
 * or one of an unexpected shape, is simply left out (`ClientClockSchema`).
 */
import { ClientClockSchema, type ClientClock } from "./schemas";

/** `{ timeZone, locale }` for this browser, each only when it has a sane value. */
export function clientClock(): ClientClock {
  let timeZone: unknown;
  let locale: unknown;
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    // No Intl time zone support: the agent states the time in UTC only.
  }
  try {
    locale = typeof navigator === "undefined" ? undefined : navigator.language;
  } catch {
    // No navigator (a worker or a test environment without one).
  }
  const parsed = ClientClockSchema.parse({ timeZone, locale });
  const out: ClientClock = {};
  if (parsed.timeZone) out.timeZone = parsed.timeZone;
  if (parsed.locale) out.locale = parsed.locale;
  return out;
}
