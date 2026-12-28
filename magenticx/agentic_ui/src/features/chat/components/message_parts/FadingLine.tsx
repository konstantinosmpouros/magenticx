import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";

/**
 * One line of text that never wraps: what does not fit fades out at the right
 * edge instead of ending in dots. The fade shows only when the text really is
 * cut, so a line that fits keeps its last letters. The whole text is on hover.
 * Written here because CSS alone cannot tell whether a line overflows.
 */
export function FadingLine({ text, className }: { text: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);

  useLayoutEffect(() => {
    const line = ref.current;
    if (!line) return;
    const measure = () => setCut(line.scrollWidth > line.clientWidth + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(line);
    return () => observer.disconnect();
  }, [text]);

  return (
    <span
      ref={ref}
      title={text}
      data-cut={cut || undefined}
      className={cn(
        "min-w-0 overflow-hidden whitespace-nowrap",
        cut && "[mask-image:linear-gradient(to_right,black_calc(100%-4rem),transparent)]",
        className,
      )}
    >
      {text}
    </span>
  );
}
