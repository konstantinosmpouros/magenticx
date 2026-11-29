import type { SVGProps } from "react";

import { cn } from "@/shared/lib/utils";

/**
 * The Model Context Protocol mark: three linked strokes, the protocol's own
 * logo. Drawn here because no icon set we use carries it — lucide's `Server`
 * says "a machine", not "an MCP server". Stroked in `currentColor` with round
 * caps, so it themes and scales like the rest. The stroke is a touch lighter
 * than the official mark's: its three strokes overlap, and any heavier they
 * run together below ~24px.
 */
export function McpIcon({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 195 195"
      fill="none"
      stroke="currentColor"
      strokeWidth={11}
      strokeLinecap="round"
      aria-hidden
      focusable={false}
      className={cn("h-4 w-4 shrink-0", className)}
      {...props}
    >
      <path d="M25 97.8528L92.8823 29.9706C102.255 20.598 117.451 20.598 126.823 29.9706C136.196 39.3431 136.196 54.5391 126.823 63.9117L75.5581 115.177" />
      <path d="M76.2653 114.47L126.823 63.9117C136.196 54.5391 151.392 54.5391 160.765 63.9117L161.118 64.2652C170.491 73.6378 170.491 88.8338 161.118 98.2063L99.7248 159.6C96.6006 162.724 96.6006 167.789 99.7248 170.913L112.331 183.52" />
      <path d="M109.853 46.9411L59.6482 97.1457C50.2757 106.518 50.2757 121.714 59.6482 131.087C69.0208 140.459 84.2168 140.459 93.5894 131.087L143.794 80.8822" />
    </svg>
  );
}
