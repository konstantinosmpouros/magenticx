import type { SVGProps } from "react";

import { cn } from "@/shared/lib/utils";

/**
 * The Plugins mark: a plug, prongs up-left, whose cable loops all the way
 * round it as a ring and ends in a short tail. Drawn here because no icon set we use has a plug with its cable as a
 * ring — lucide's `Plug` alone reads as "power", not "add-ons". Built on
 * lucide's grid (24 viewBox, stroke 2, round caps and joins) so it sits with
 * the sidebar's other icons at any size; colour comes from `currentColor`.
 */
export function PluginsIcon({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable={false}
      className={cn("h-4 w-4 shrink-0", className)}
      {...props}
    >
      {/* The plug, drawn upright about the centre and turned 45° so the prongs point up-left. */}
      <g transform="rotate(-45 12 12)">
        <path d="M9 10h6v1.5a3 3 0 0 1-6 0Z" />
        <path d="M10.5 10V7.6" />
        <path d="M13.5 10V7.6" />
      </g>
      {/* The cable: out of the plug's base, down and round as a full ring (radius 9), ending in a short tail low on the right. */}
      <path d="M14.12 13.62C15.6 15.1 16.2 17.2 15.2 19.1C13.9 21.4 9.4 21.4 6.6 19.2A9 9 0 1 1 20.4 15.6" />
      <path d="M20.4 15.6L21.6 16.6" />
    </svg>
  );
}
