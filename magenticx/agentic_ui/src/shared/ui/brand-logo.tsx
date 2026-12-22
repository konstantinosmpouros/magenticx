import { useTheme } from "next-themes";

import { cn } from "@/shared/lib/utils";
import { brandLogoFor, type ThemeMode } from "@/styles/theme/themes";

/**
 * The magenticX logo — the product's own, as opposed to the soft-node brand
 * mark (brand-mark.tsx) and the AI's orb: a black and white magnet in a rounded
 * tile. Its artwork lives in ONE place, `BRAND_LOGOS` in styles/theme/themes.ts.
 *
 * It takes the ink for the active theme. Pass `on` when it sits on a surface
 * that keeps its own colour whatever the theme (the always-dark panels, the
 * sign-in page's night sky). Decorative unless given a `label`. The tile is part
 * of the logo, so never frame it in another one.
 */
type BrandLogoProps = {
  /** The background it sits on, when that is not the active theme's. */
  on?: ThemeMode;
  /** Accessible name; omit when it is decoration next to the product's name. */
  label?: string;
  className?: string;
};

export function BrandLogo({ on, label, className }: BrandLogoProps) {
  const { resolvedTheme } = useTheme();

  return (
    <img
      src={brandLogoFor(resolvedTheme, on)}
      alt={label ?? ""}
      aria-hidden={label ? undefined : true}
      draggable={false}
      className={cn("shrink-0 select-none object-contain", className)}
    />
  );
}
