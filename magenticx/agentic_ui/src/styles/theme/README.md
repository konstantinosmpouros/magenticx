# Theme

Every color of the app is defined in this folder. Components use the semantic
tokens (`bg-background`, `text-primary`, `border-border`, ...) and never raw
colors, so changing a palette or adding a theme only touches these files.

| File | Holds |
|---|---|
| `palette.css` | The six palettes, four swatches each (`--daylight-1` ... `--citrus-4`), and the shared ink. Carbon's are Obsidian's. |
| `light.css` | The tokens every light theme shares, written in terms of each theme's roles, and the file marks (`--file-word`, `--file-pdf`, `--file-mark-fg`, ...): the colours Word, PDF and other files are known by, for `FileTypeIcon`; the same in every light theme. |
| `daylight.css`, `aurora.css`, `sunset.css`, `sage.css`, `citrus.css` | One light theme each: only its roles (primary, glow, gradient, surface tint, orb halo). Daylight is also the default (`:root`). |
| `carbon.css` | The second dark theme: Obsidian's tokens (it carries the `dark` class) with lighter neutral greys, Claude-like, and its own `--app-frame`. Imported after `obsidian.css`. |
| `obsidian.css` | The dark theme (Midnight's violet, glows and orb on true black and grey surfaces), in full; also the always-dark scope (`.dark`). |
| `themes.ts` | The list of themes (id, label, tagline, light or dark, picker colors, optional `orb` and `mark`), the logo's two inks (`BRAND_LOGOS`), `themeFor`, `brandLogoFor`, `orbFor`, `markFor`. |

## Swatches and the primary color

A theme's swatches are for decoration (gradients, glows, the picker). Text,
links and buttons use `--theme-primary`: one of the swatches, deepened until
white text on it reaches 4.5:1 (on Obsidian, lifted until it reads on black).
Each theme file says which swatch it uses and why. The orb's halo uses
`--orb-glow-1..3` (`../orb.css`); sub-agent cards use `--subagent-active*`
(the primary and the glow). A gradient that starts at the primary ends at
`--primary-end` (`to-primary-end`: the research card's icon, bar and wash): a
violet from `light.css`, or the theme's own swatch where the violet would clash,
always deep enough for a white icon (on the dark themes, light enough for a dark one).

## How a theme is applied

- The saved choice (localStorage `theme`) sets `data-theme="<id>"` on
  `<html>`; the theme's file sets its values under `:root[data-theme="<id>"]`.
  There is no System option: on a first visit (nothing stored, or a `system`
  stored before the option was removed) the device's preference picks Daylight
  or Obsidian once, and that is stored as an explicit choice
  (`resolveStoredTheme` in `themes.ts`, mirrored in `theme-init.js`). Later
  changes to the device's preference do not change the theme.
- A dark theme also gets the `dark` class, which Tailwind's `dark:` variant
  uses, and `color-scheme: dark`. Surfaces that carry `dark` themselves take
  Obsidian's tokens in every theme.
- `public/theme-init.js` applies the saved theme before the app renders (no
  flash of the default) and writes the migrated choice back once: a legacy
  `light` / `dark` becomes `daylight` / `obsidian` (and `midnight`, the dark theme Obsidian replaced, becomes `obsidian`), a missing or `system` value
  the theme the device prefers. `App.tsx` runs the same migration
  (`migrateStoredTheme`) before next-themes mounts and passes its result as
  `defaultTheme` (`enableSystem` is off), so the two always agree; next-themes
  (with `THEME_ATTRIBUTE_VALUES` as its `value` map) and `ThemeModeSync`
  (`src/shared/ui/theme-mode-sync.tsx`) keep it in step afterwards.
- Code that needs light vs dark asks `themeFor(resolvedTheme).mode`, never
  `resolvedTheme === "dark"`, so it keeps working for every theme.

## Adding a palette

1. Add its four swatches to `palette.css` (`--<id>-1` ... `--<id>-4`; its card in
   Settings reads the first and third).
2. A light theme: copy `aurora.css` to `<id>.css` and set its roles and its
   `--orb-glow-*`. A dark theme: copy `obsidian.css` and set its tokens.
3. Import it in `src/index.css`, with the other themes (before `obsidian.css`).
4. Add it to `THEMES` in `themes.ts` (label, tagline, mode, preview colors,
   and its `orb` and `mark` artwork — see below).
   Settings → General lists it from there; its name and words go in the `settings`
   catalogue (`general.themes.<id>`) in every language, the English ones here being
   the fallback.
5. Add its id to `THEMES` in `public/theme-init.js`, and to `DARK_THEMES` there
   if it is dark.

## The logo

The logo (a black and white magnet in a rounded tile) is the same in every
theme. It has two inks, `BRAND_LOGOS` in `themes.ts`: the black tile on light
backgrounds, the white tile on dark ones. `BrandLogo`
(`src/shared/ui/brand-logo.tsx`) takes the ink for the active theme, or for `on`
when it sits on a surface with its own colour. The files are in
`public/brand/logos/magnet/`, with the tab and home-screen icons that
`index.html` names. Each SVG holds three cuts and picks one by the
size it is drawn at: the normal one, one for 36px (the sidebar) whose edges land
on whole pixels, and a bolder one for 32px and below.

## A per-theme orb or brand mark

Both are optional fields of the theme's `THEMES` entry; without them a theme
gets the default (`DEFAULT_ORB` (the Daylight orb), `DEFAULT_MARK` (the Daylight
mark)). Every theme has its own orb today (cybermem-gov's Fluid Orb, the same
files: `public/brand/logos/fluid-orb/<id>-mark.webp`; full-size sources in
`brand-sources/fluid-orb/`) and its own mark
(`public/brand/logos/soft-node/<id>-mark.webp`).

- Orb: put a square WebP (512px, transparent background, lossy ~q86 / alpha
  ~q95; the full-size PNG goes in `brand-sources/fluid-orb/`) in `public/` and set
  `orb: "/<file>.webp"`. 512px covers the largest orb on a 3x screen, and a
  power-of-two square goes to the GPU without a redraw (`logo-renderer.ts`). Every orb uses it (`orbFor`, `src/shared/ui/orb.tsx`);
  only the active theme's file is fetched, and a theme change cross-fades it.
  New artwork always gets a new file name, never the old one overwritten:
  `public/` files are cached by the browser and Cloudflare for a day under
  their URL, so a replaced file keeps showing the old artwork until then.
  Retune that theme's `--orb-glow-1..3` in its CSS file to the artwork's own
  colours, so the halo matches it.
- Brand mark (the "soft node": a rounded glass diamond with a wave): put a
  square WebP (512px, transparent background, ~30 KB) in
  `public/brand/logos/soft-node/<id>-mark.webp` and set
  `mark: "/brand/logos/soft-node/<id>-mark.webp"`. `BrandMark`
  (`src/shared/ui/brand-mark.tsx`, styled by `src/styles/brand-mark.css`) draws
  it at the size the caller gives, floating over a glow in the theme's
  `--primary`, still under reduced motion. It stands for the product where
  the orb would wrongly stand for the AI (the Automations page); the orb stays
  the AI's. Export only the mark — the large PNG, card and lockup files stay
  in the brand source.
