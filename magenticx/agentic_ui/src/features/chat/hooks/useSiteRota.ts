/**
 * The sites in Research's scene, place by place, as they take turns while it
 * works (the rules are `siteRota.ts`): a new one at a calm rhythm, the one
 * being read at once, each only when its icon has loaded.
 *
 * It waits with one timer, for the next change, and only while there is one to
 * make: none with room for all, off screen or in a hidden tab. With less motion
 * asked for nobody takes turns: the newest sites stand.
 */
import { useEffect, useState } from "react";
import { useReducedMotion } from "framer-motion";

import { changePlaces, EMPTY_ROTA, fillPlaces, newestSites, nextSites, waitingSites } from "@/features/chat/lib/siteRota";
import { useLoadedSiteIcons } from "./useLoadedSiteIcons";

/** From one change to the next (ms). */
const RHYTHM = 1800;
/** The least between two changes: who leaves is gone before anyone can come back. */
const APART = 450;
/** How many of those who wait have their icons loaded ahead. */
const AHEAD = 4;

const tabShown = () => document.visibilityState !== "hidden";

export function useSiteRota(
  sites: readonly string[],
  /** The site the work is at; null when it is at none. */
  reading: string | null,
  /** How many places there are. */
  count: number,
  onScreen: boolean,
): readonly string[] {
  const still = useReducedMotion() === true;
  const [shownTab, setShownTab] = useState(tabShown);
  const [rota, setRota] = useState(EMPTY_ROTA);
  const [changedAt, setChangedAt] = useState(0);
  // A narrower card has fewer places.
  const current = rota.places.length > count ? { ...rota, places: rota.places.slice(0, count), since: rota.since.slice(0, count) } : rota;
  const waiting = waitingSites(current, sites);
  const urgent = reading !== null && waiting.includes(reading) ? reading : null;
  const ready = useLoadedSiteIcons(
    still ? sites : [...(urgent ? [urgent] : []), ...waiting.slice(0, count - current.places.length + AHEAD)],
  );
  const filled = still ? current : fillPlaces(current, sites, count, ready);
  // Free places take who is there while rendering: no frame without them.
  if (filled !== rota) setRota(filled);

  useEffect(() => {
    const onChange = () => setShownTab(tabShown());
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);

  useEffect(() => {
    if (still || !onScreen || !shownTab || filled.places.length < count) return undefined;
    const now = urgent !== null && ready(urgent);
    const coming = now ? [urgent] : nextSites(filled, sites, ready);
    if (!coming.length) return undefined;
    const timer = window.setTimeout(
      () => {
        setRota(changePlaces(filled, coming, reading));
        setChangedAt(performance.now());
      },
      Math.max(0, changedAt + (now ? APART : RHYTHM) - performance.now()),
    );
    return () => window.clearTimeout(timer);
  }, [still, onScreen, shownTab, filled, count, urgent, ready, sites, reading, changedAt]);

  if (!still) return filled.places;
  // Up to the first icon still loading, so nobody's place changes when it comes.
  const loading = sites.findIndex((site) => !ready(site));
  return newestSites(loading < 0 ? sites : sites.slice(0, loading), count);
}
