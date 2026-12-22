/**
 * The themes the user can pick. One entry per theme; its colors live in
 * `<id>.css` in this folder, under `:root[data-theme="<id>"]` (see README.md).
 *
 * Read by the app (Settings → General, the sidebar logo, the orb, the brand
 * mark, toasts, anything that needs to know light from dark). `public/theme-init.js` runs
 * before the app loads and keeps its own copy of the ids, the dark ids, the
 * legacy aliases and the first-run choice (resolveStoredTheme): update it when
 * adding a theme.
 *
 * There is no "System" theme: a first visit (or a "system" stored before it was
 * removed) gets Daylight or Obsidian from the device's preference at that
 * moment, stored as an explicit choice.
 */
export type ThemeMode = "light" | "dark";

export type ThemeDefinition = {
  /** Stored in localStorage and set as `data-theme` on <html>. */
  id: string;
  label: string;
  description: string;
  /** Dark themes also get the `dark` class, which Tailwind's `dark:` variant uses. */
  mode: ThemeMode;
  /** Colors for the theme's card in Settings → General: background, surface, accent. */
  preview: { background: string; surface: string; accent: string };
  /**
   * The orb artwork for this theme (a square WebP under `public/`). Optional:
   * without one the theme gets DEFAULT_ORB. Retune the theme's --orb-glow-*
   * (its CSS file) to a new artwork's colours.
   */
  orb?: string;
  /**
   * The "soft node" brand mark for this theme (a square WebP under `public/`),
   * drawn by `BrandMark` (src/shared/ui/brand-mark.tsx). Optional: without one
   * the theme gets DEFAULT_MARK.
   */
  mark?: string;
};

/**
 * The magenticX logo: the ONE place its artwork is named. Every logo in the
 * app (the sidebar, the sign-in page, the share and report panels, the
 * settings rail, the shared-conversation header) draws it through `BrandLogo`
 * (src/shared/ui/brand-logo.tsx), which reads it here.
 *
 * The logo is a magnet drawing in a ball, black and white, centred in a
 * rounded tile. It is the same in every theme and only turns with the
 * background it sits on: the white tile on dark, the black tile on light.
 * Colour belongs to the orb. The tab and home-screen icons (index.html) live in
 * the same folder. `public/` files are cached for a day under their URL, so a
 * new logo needs new file names.
 */
export const BRAND_LOGOS: Record<ThemeMode, string> = {
  light: "/brand/logos/magnet/logo-on-light.svg",
  dark: "/brand/logos/magnet/logo-on-dark.svg",
};

/** The orb a theme without its own `orb` gets (the Daylight artwork). */
export const DEFAULT_ORB = "/brand/logos/fluid-orb/daylight-mark.webp";

/** The brand mark a theme without its own `mark` gets (the Daylight artwork). */
export const DEFAULT_MARK = "/brand/logos/soft-node/daylight-mark.webp";

// The labels and descriptions below are the English defaults only: every
// screen shows them through `settings:general.themes.<id>` / `auth:` keys.
/* eslint-disable no-restricted-syntax -- English fallback copy, translated where shown */
export const THEMES: readonly ThemeDefinition[] = [
  {
    id: "daylight",
    label: "Daylight",
    description: "Clear. Modern. Open.",
    mode: "light",
    preview: { background: "#f1f8fd", surface: "#dcebf7", accent: "#0277cd" },
    orb: "/brand/logos/fluid-orb/daylight-mark.webp",
    mark: "/brand/logos/soft-node/daylight-mark.webp",
  },
  {
    id: "obsidian",
    label: "Obsidian",
    description: "Calm. Focused. Precise.",
    mode: "dark",
    preview: { background: "#0a0a0a", surface: "#161616", accent: "#a576fa" },
    // Midnight's artwork, unchanged: Obsidian replaced Midnight's navy, not its orb, logo or mark.
    orb: "/brand/logos/fluid-orb/midnight-mark.webp",
    mark: "/brand/logos/soft-node/midnight-mark.webp",
  },
  {
    id: "carbon",
    label: "Carbon",
    description: "Soft. Quiet. Easy on the eyes.",
    mode: "dark",
    preview: { background: "#1a1a1a", surface: "#2e2e2e", accent: "#a576fa" },
    // Obsidian's violet set on lighter greys: the same Midnight artwork.
    orb: "/brand/logos/fluid-orb/midnight-mark.webp",
    mark: "/brand/logos/soft-node/midnight-mark.webp",
  },
  {
    id: "aurora",
    label: "Aurora",
    description: "Bold. Dynamic. Inspiring.",
    mode: "light",
    preview: { background: "#f0f6fd", surface: "#dde9f8", accent: "#8a45f6" },
    orb: "/brand/logos/fluid-orb/aurora-mark.webp",
    mark: "/brand/logos/soft-node/aurora-mark.webp",
  },
  {
    id: "sunset",
    label: "Sunset",
    description: "Warm. Creative. Optimistic.",
    mode: "light",
    preview: { background: "#faf7f8", surface: "#f1e6ea", accent: "#dd0374" },
    orb: "/brand/logos/fluid-orb/sunset-mark.webp",
    mark: "/brand/logos/soft-node/sunset-mark.webp",
  },
  {
    id: "sage",
    label: "Sage",
    description: "Balanced. Natural. Sustainable.",
    mode: "light",
    preview: { background: "#f1f9f9", surface: "#dcefef", accent: "#024d58" },
    orb: "/brand/logos/fluid-orb/sage-mark.webp",
    mark: "/brand/logos/soft-node/sage-mark.webp",
  },
  {
    id: "citrus",
    label: "Citrus",
    description: "Vibrant. Creative. Positive.",
    mode: "light",
    preview: { background: "#f9f8f7", surface: "#efebe6", accent: "#c74b05" },
    orb: "/brand/logos/fluid-orb/citrus-mark.webp",
    mark: "/brand/logos/soft-node/citrus-mark.webp",
  },
];
/* eslint-enable no-restricted-syntax */

export const DEFAULT_LIGHT_THEME = "daylight";
export const DEFAULT_DARK_THEME = "obsidian";

export const THEME_IDS: string[] = THEMES.map((theme) => theme.id);

/**
 * Names stored before the palette themes existed (and Midnight, which
 * Obsidian replaced), with the theme each one means. `public/theme-init.js` rewrites a stored legacy name once; this map
 * covers the rest.
 */
export const LEGACY_THEME_ALIASES: Record<string, string> = {
  light: DEFAULT_LIGHT_THEME,
  dark: DEFAULT_DARK_THEME,
  // Obsidian replaced Midnight as the dark theme.
  midnight: DEFAULT_DARK_THEME,
};

/**
 * next-themes' `value` map (the `data-theme` written for each name): every
 * theme id to itself, plus the legacy names.
 */
export const THEME_ATTRIBUTE_VALUES: Record<string, string> = {
  ...Object.fromEntries(THEME_IDS.map((id) => [id, id])),
  ...LEGACY_THEME_ALIASES,
};

/**
 * The theme definition for a stored or resolved name (next-themes'
 * `resolvedTheme`), legacy names included. Anything unknown falls back to
 * Daylight.
 */
export function themeFor(name: string | undefined | null): ThemeDefinition {
  const id = THEME_ATTRIBUTE_VALUES[name ?? ""] ?? DEFAULT_LIGHT_THEME;
  return THEMES.find((theme) => theme.id === id) ?? THEMES[0];
}

/** The logo to draw on `on`, or on the theme's own background without one. */
export function brandLogoFor(name: string | undefined | null, on?: ThemeMode): string {
  return BRAND_LOGOS[on ?? themeFor(name).mode];
}

/** The orb artwork for a theme name: its own, or the default. */
export function orbFor(name: string | undefined | null): string {
  return themeFor(name).orb ?? DEFAULT_ORB;
}

/** The soft-node brand mark for a theme name: its own, or the default. */
export function markFor(name: string | undefined | null): string {
  return themeFor(name).mark ?? DEFAULT_MARK;
}

/**
 * The theme to store for what localStorage holds. A theme id stays; a legacy
 * "light" / "dark" becomes Daylight / Obsidian (so does "midnight"); nothing stored, "system" (the
 * removed System option) or an unknown name becomes Daylight or Obsidian from
 * the device's preference now. `public/theme-init.js` does the same before the
 * first paint; keep the two in step.
 */
export function resolveStoredTheme(
  stored: string | null | undefined,
  prefersDark: boolean,
): string {
  if (stored && THEME_IDS.includes(stored)) return stored;
  if (stored && LEGACY_THEME_ALIASES[stored]) return LEGACY_THEME_ALIASES[stored];
  return prefersDark ? DEFAULT_DARK_THEME : DEFAULT_LIGHT_THEME;
}

function prefersDarkScheme(): boolean {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

/**
 * The stored theme, migrated and written back as an explicit choice (a no-op
 * when theme-init.js already did it). Called once before next-themes mounts;
 * its result is next-themes' `defaultTheme`, so with storage blocked the app
 * still starts on the theme theme-init.js painted.
 */
export function migrateStoredTheme(storageKey = "theme"): string {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(storageKey);
  } catch {
    // No storage (private mode, blocked).
  }
  const theme = resolveStoredTheme(stored, prefersDarkScheme());
  if (stored !== theme) {
    try {
      window.localStorage.setItem(storageKey, theme);
    } catch {
      // No storage: the choice lasts for this page only.
    }
  }
  return theme;
}
