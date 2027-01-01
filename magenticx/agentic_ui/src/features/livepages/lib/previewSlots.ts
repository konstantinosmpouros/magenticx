/**
 * How many small pages run at once. Each is a whole document with its own
 * scripts and photos, so a long chat of pages keeps a few alive: those near the
 * view take a slot in the order they came near, the rest wait for one that
 * leaves. No React.
 */
export const MAX_LIVE_PREVIEWS = 3;

const claims: object[] = [];
const listeners = new Set<() => void>();

const changed = () => listeners.forEach((listener) => listener());

/** Asks for a slot; the returned function gives it back. */
export function claimPreviewSlot(claim: object): () => void {
  claims.push(claim);
  changed();
  return () => {
    const at = claims.indexOf(claim);
    if (at < 0) return;
    claims.splice(at, 1);
    changed();
  };
}

export function hasPreviewSlot(claim: object): boolean {
  const at = claims.indexOf(claim);
  return at >= 0 && at < MAX_LIVE_PREVIEWS;
}

export function subscribePreviewSlots(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
