import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/shared/lib/utils";

/**
 * The part of a Plugins row that opens in place: an MCP server's tools, a
 * skill's provenance and files, a built-in skill's files. Every row on the
 * page opens through this one component, so they all move the same way.
 *
 * The one height animation on the page, on purpose: an opening row has to
 * push the rows below it, and fading content in at full height made them
 * jump. Animating grid rows 0fr → 1fr lets the browser interpolate to the
 * content's real height with no measuring, so the rows below glide; the
 * content fades and settles 6px with it. Opening runs 300ms ease-out, closing
 * 200ms ease-in. Reduced motion: it simply opens and closes.
 *
 * The content mounts on the first open (a closed row costs nothing) and then
 * stays, so closing has something to animate. While closed it is `inert` and
 * hidden from assistive tech: nothing in a folded row takes focus.
 */
export function ExpandPanel({
  open,
  id,
  className,
  children,
}: {
  open: boolean;
  id?: string;
  /** Padding and spacing of the content, inside the clipping box. */
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [everOpened, setEverOpened] = useState(open);
  // Set during render, not in an effect: the content has to be there on the
  // very frame the rows start to grow, or the track opens to nothing and
  // then jumps to the content's height.
  if (open && !everOpened) setEverOpened(true);

  // React 18 has no `inert` prop; set the attribute directly.
  useEffect(() => {
    ref.current?.toggleAttribute("inert", !open);
  }, [open]);

  return (
    <div
      ref={ref}
      id={id}
      aria-hidden={!open}
      className={cn(
        "grid transition-[grid-template-rows,opacity] motion-reduce:transition-none",
        open
          ? "grid-rows-[1fr] opacity-100 duration-300 ease-[cubic-bezier(0.23,1,0.32,1)]"
          : "grid-rows-[0fr] opacity-0 duration-200 ease-in",
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <div
          className={cn(
            "transition-transform motion-reduce:transform-none motion-reduce:transition-none",
            open
              ? "translate-y-0 duration-300 ease-[cubic-bezier(0.23,1,0.32,1)]"
              : "-translate-y-1.5 duration-200 ease-in",
            className,
          )}
        >
          {everOpened ? children : null}
        </div>
      </div>
    </div>
  );
}
