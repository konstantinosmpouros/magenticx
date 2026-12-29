import type { SVGProps } from "react";

/**
 * The conversation's side panel: a short list of different things (agents,
 * plan, files). Drawn here because lucide has no such mark, on its 24px grid
 * and 2px stroke; its `PanelRight` read as the sidebar's own toggle.
 */
export function SidePanelIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <circle cx="6" cy="7" r="3" />
      <path d="M13 7h8" />
      <rect x="3" y="14" width="6" height="6" rx="1.5" />
      <path d="M13 17h8" />
    </svg>
  );
}
