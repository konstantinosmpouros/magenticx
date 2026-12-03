/**
 * Which persona a private chat's pet wears, and the rules for picking it.
 *
 * Each NEW private chat (Private mode switched on over a new chat) draws a
 * random persona, never the one the last private chat wore. The pick is kept
 * for that chat: a re-render or a remount of the greeting (voice mode, a page
 * over the chat, a reload) shows the same persona. Both facts live in
 * sessionStorage under one key: the persona, and whether its chat is still
 * open. Storage can be missing or refuse (a private window, blocked site
 * data), so a module-level copy backs it up and everything works without it.
 *
 * Nothing here is sensitive: it is a cosmetic choice, read back through a
 * guard that accepts only a known persona id.
 */
import type { PrivatePersonaId } from "@/shared/lib/types";

import { PRIVATE_PERSONA_IDS } from "./privatePersonas";

const STORAGE_KEY = "magenticx.privatePersona";

/** The persona of the current (or the last) private chat, and whether that chat is still open. */
type PersonaRecord = { persona: PrivatePersonaId; open: boolean };

/** The fallback when sessionStorage is unavailable, and whether the last write to it failed. */
let memory: PersonaRecord | null = null;
let storageFailed = false;

const isPersonaId = (value: unknown): value is PrivatePersonaId =>
  typeof value === "string" && (PRIVATE_PERSONA_IDS as string[]).includes(value);

/** The stored record, if any and well-formed (anything else reads as none). */
function readRecord(): PersonaRecord | null {
  let raw: string | null;
  try {
    raw = window.sessionStorage.getItem(STORAGE_KEY);
  } catch {
    // Storage blocked: the memory copy is all there is.
    return memory;
  }
  // Nothing stored: none, unless the last write never reached storage.
  if (raw === null) return storageFailed ? memory : null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      const { persona, open } = parsed as Record<string, unknown>;
      if (isPersonaId(persona) && typeof open === "boolean") return { persona, open };
    }
  } catch {
    // Not JSON: read as none.
  }
  return null;
}

function writeRecord(record: PersonaRecord) {
  memory = record;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(record));
    storageFailed = false;
  } catch {
    // Storage blocked or full: the memory copy carries on.
    storageFailed = true;
  }
}

/**
 * A random persona other than `last` (any persona when there is none), so
 * two private chats in a row never wear the same one. `random` is injectable
 * for tests (a value in [0, 1), like Math.random).
 */
export function pickPrivatePersona(last: PrivatePersonaId | null, random: () => number = Math.random): PrivatePersonaId {
  const pool = last ? PRIVATE_PERSONA_IDS.filter((id) => id !== last) : PRIVATE_PERSONA_IDS;
  return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
}

/** A new private chat starts: a fresh pick, never the last chat's persona. */
export function startPrivatePersona(random?: () => number): PrivatePersonaId {
  const persona = pickPrivatePersona(readRecord()?.persona ?? null, random);
  writeRecord({ persona, open: true });
  return persona;
}

/**
 * The persona of the private chat on screen: the open chat's own, or a fresh
 * pick when no private chat is open (the page opened straight into one).
 */
export function resumePrivatePersona(random?: () => number): PrivatePersonaId {
  const record = readRecord();
  return record?.open ? record.persona : startPrivatePersona(random);
}

/** The private chat ended: its persona is kept only as "the last one", so the next chat avoids it. */
export function endPrivatePersona() {
  const record = readRecord();
  if (record?.open) writeRecord({ persona: record.persona, open: false });
}

/**
 * The next quote from a persona's bag: lines come in a random order, none
 * repeated until all have been said. A `paired` line (an act's own) is said
 * instead and taken out of the bag. Returns the line and the bag left.
 */
export function drawQuote(
  bag: string[],
  quotes: string[],
  paired?: string,
  random: () => number = Math.random,
): { line: string | undefined; bag: string[] } {
  const left = bag.length ? bag : shuffled(quotes, random);
  if (paired) return { line: paired, bag: left.filter((q) => q !== paired) };
  const [line, ...rest] = left;
  return { line, bag: rest };
}

/** A copy in random order (Fisher-Yates). */
function shuffled<T>(items: T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
