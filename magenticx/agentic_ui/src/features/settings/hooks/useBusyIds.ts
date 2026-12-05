import { useCallback, useRef, useState } from "react";

/**
 * Which rows have a write in flight, by id, for Settings → Providers' rows
 * and dialogs. `withBusy` runs one write per id at a time: the synchronous
 * mirror (a ref) refuses a second one before React has re-rendered, so a
 * double click never sends two writes; it resolves undefined when refused.
 */
export function useBusyIds() {
  const busyRef = useRef<Set<string>>(new Set());
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());

  const withBusy = useCallback(async <T,>(id: string, work: () => Promise<T>): Promise<T | undefined> => {
    if (busyRef.current.has(id)) return undefined;
    busyRef.current.add(id);
    setBusyIds(new Set(busyRef.current));
    try {
      return await work();
    } finally {
      busyRef.current.delete(id);
      setBusyIds(new Set(busyRef.current));
    }
  }, []);

  const isBusy = useCallback((id: string) => busyIds.has(id), [busyIds]);

  return { withBusy, isBusy };
}
