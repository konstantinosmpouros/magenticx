import { Minus, Plus, Scan } from "lucide-react";
import { useReactFlow } from "@xyflow/react";

import { cn } from "@/shared/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { useTranslation } from "react-i18next";

/** A zoom button: 28px, its 44px touch target an invisible hit area (desktop density kept). */
const ZOOM_BUTTON =
  "relative flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring [&_svg]:h-3.5 [&_svg]:w-3.5 [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-x-2 [@media(pointer:coarse)]:after:-inset-y-1 [@media(pointer:coarse)]:after:content-['']";

/**
 * Zoom in, zoom out, fit (plan 50 §3.2): a small vertical pill floating on
 * the canvas, in place of React Flow's `<Controls>`. Bottom-left on a desktop,
 * bottom-right above the bar on a phone (`className` places it). Inside the
 * canvas's React Flow provider.
 */
export function ZoomPill({
  onFit,
  onUserZoom,
  className,
  style,
  duration,
}: {
  onFit: () => void;
  /** A zoom by the user: the builder stops re-framing on resize. */
  onUserZoom?: () => void;
  className?: string;
  style?: React.CSSProperties;
  duration: number;
}) {
  const { t } = useTranslation("workflows");
  const flow = useReactFlow();
  const items = [
    {
      label: t("zoom.in"),
      icon: <Plus aria-hidden />,
      run: () => {
        onUserZoom?.();
        void flow.zoomIn({ duration });
      },
    },
    {
      label: t("zoom.out"),
      icon: <Minus aria-hidden />,
      run: () => {
        onUserZoom?.();
        void flow.zoomOut({ duration });
      },
    },
    { label: t("commands.fit"), hint: "1", icon: <Scan aria-hidden />, run: onFit },
  ];
  return (
    <div
      className={cn(
        "absolute z-20 flex flex-col gap-0.5 rounded-xl border border-border/70 bg-card/95 p-1 shadow-[0_8px_24px_-16px_hsl(var(--foreground)/0.5)] backdrop-blur",
        className,
      )}
      style={style}
      role="toolbar"
      aria-label={t("zoom.label")}
      aria-orientation="vertical"
      data-testid="workflow-zoom-pill"
    >
      {items.map((item) => (
        <Tooltip key={item.label}>
          <TooltipTrigger asChild>
            <button type="button" onClick={item.run} aria-label={item.label} className={ZOOM_BUTTON}>
              {item.icon}
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" className="text-xs">
            {item.label}
            {item.hint ? <span className="ml-1.5 text-muted-foreground">{item.hint}</span> : null}
          </TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}
