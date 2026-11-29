/**
 * A Lucide icon drawn by name, fetched on first use (`shared/lib/lucideIcons`).
 *
 * Written here rather than taken from lucide-react: its own `DynamicIcon`
 * arrived in 0.469, after the version this app pins (0.462), which ships only
 * the `dynamicIconImports` map this wraps. Until the icon is in, an empty SVG
 * of the same size holds its place, so nothing shifts when it lands; a name
 * Lucide does not have draws `fallback` instead.
 */
import { forwardRef, useEffect, useState } from "react";
import type { LucideIcon, LucideProps } from "lucide-react";

import { loadLucideIcon, peekLucideIcon } from "@/shared/lib/lucideIcons";

export type LucideDynamicIconProps = Omit<LucideProps, "ref"> & {
  /** The icon's kebab-case Lucide name. */
  name: string;
  /** Drawn when Lucide has no icon by that name. */
  fallback: LucideIcon;
};

export const LucideDynamicIcon = forwardRef<SVGSVGElement, LucideDynamicIconProps>(
  function LucideDynamicIcon({ name, fallback: Fallback, ...props }, ref) {
    const [icon, setIcon] = useState(() => ({ name, value: peekLucideIcon(name) }));
    // A different name starts unknown again (the state is per name).
    const Icon = icon.name === name ? icon.value : peekLucideIcon(name);

    useEffect(() => {
      if (Icon !== undefined) return;
      let live = true;
      void loadLucideIcon(name).then((value) => {
        if (live) setIcon({ name, value });
      });
      return () => {
        live = false;
      };
    }, [name, Icon]);

    if (Icon) return <Icon ref={ref} {...props} />;
    if (Icon === null) return <Fallback ref={ref} {...props} />;
    const { size = 24, className, style } = props;
    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        aria-hidden="true"
        className={className}
        style={style}
        data-icon-loading=""
      />
    );
  },
);
