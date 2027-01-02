/**
 * Which sites stand in Research's scene while it reads: a few places, and more
 * sites than that, so they take turns. Pure; `useSiteRota` keeps the time.
 *
 * A site has one place at most. Who waits comes in by turn: those never shown
 * first, then the one that has been away longest. Who leaves is who has stood
 * longest, never the site being read.
 */

export type SiteRota = {
  /** The site at each place. */
  places: readonly string[];
  /** The step at which each place last changed. */
  since: readonly number[];
  /** The step at which a site left. */
  left: Readonly<Record<string, number>>;
  /** Counts the changes. */
  step: number;
};

export const EMPTY_ROTA: SiteRota = { places: [], since: [], left: {}, step: 0 };

/** This many sites never shown yet, and two change at a time instead of one. */
const MANY_WAITING = 4;

/** The sites without a place, in the order they come in. */
export function waitingSites({ places, left }: SiteRota, sites: readonly string[]): string[] {
  const shown = new Set(places);
  return sites.filter((site) => !shown.has(site)).sort((a, b) => (left[a] ?? -1) - (left[b] ?? -1));
}

/** Sites into the places still free; the same rota when none can come. */
export function fillPlaces(rota: SiteRota, sites: readonly string[], count: number, ready: (site: string) => boolean): SiteRota {
  const coming = waitingSites(rota, sites).filter(ready).slice(0, Math.max(0, count - rota.places.length));
  if (!coming.length) return rota;
  const step = rota.step + 1;
  return { ...rota, step, places: [...rota.places, ...coming], since: [...rota.since, ...coming.map(() => step)] };
}

/** `coming` in the places of those who have stood longest; `reading` keeps its own. */
export function changePlaces(rota: SiteRota, coming: readonly string[], reading: string | null): SiteRota {
  const step = rota.step + 1;
  const places = [...rota.places];
  const since = [...rota.since];
  const left = { ...rota.left };
  const leaving = places
    .map((_, index) => index)
    .filter((index) => places[index] !== reading)
    .sort((a, b) => since[a]! - since[b]!);
  coming.slice(0, leaving.length).forEach((site, turn) => {
    const index = leaving[turn]!;
    left[places[index]!] = step;
    places[index] = site;
    since[index] = step;
  });
  return { places, since, left, step };
}

/** Who comes in at the next turn: one, or two while many have never been seen. */
export function nextSites(rota: SiteRota, sites: readonly string[], ready: (site: string) => boolean): string[] {
  const waiting = waitingSites(rota, sites).filter(ready);
  const unseen = waiting.filter((site) => rota.left[site] === undefined).length;
  return waiting.slice(0, unseen >= MANY_WAITING ? 2 : 1);
}

/** Without turns (less motion asked for): the newest sites, each new one in the place of the oldest. */
export function newestSites(sites: readonly string[], count: number): string[] {
  const places = sites.slice(0, count);
  for (let index = count; index < sites.length; index += 1) places[index % count] = sites[index]!;
  return places;
}
