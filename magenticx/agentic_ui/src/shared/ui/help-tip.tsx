// A "?" beside a label that explains it in two or three lines: it opens on
// hover with a mouse and on tap with a finger (a Tooltip never opens on touch,
// so this is the app's Popover, opened by both). Built from the shared Popover
// rather than a new primitive.
import * as React from "react";
import { useTranslation } from "react-i18next";

import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { cn } from "@/shared/lib/utils";

/** How long the pointer may leave before it closes, so moving onto the text keeps it open. */
const CLOSE_DELAY_MS = 120;

export function HelpTip({
  label,
  children,
  className,
  contentClassName,
}: {
  /** What it explains, for its accessible name ("About Time per answer"). */
  label: string;
  children: React.ReactNode;
  className?: string;
  /** Classes for the popover, which portals to <body> (`dark` inside Settings). */
  contentClassName?: string;
}) {
  const { t } = useTranslation("common");
  const [open, setOpen] = React.useState(false);
  const closeTimer = React.useRef<number | null>(null);
  const cancelClose = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  const hoverOpen = (event: React.PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    cancelClose();
    setOpen(true);
  };
  const hoverClose = (event: React.PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    cancelClose();
    closeTimer.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
  };
  React.useEffect(() => cancelClose, []);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("helpTip.about", { label })}
          onPointerEnter={hoverOpen}
          onPointerLeave={hoverClose}
          className={cn(
            "relative inline-grid size-[15px] shrink-0 place-items-center rounded-full text-[10px] font-bold leading-none text-muted-foreground ring-1 ring-inset ring-muted-foreground/40 transition-colors hover:text-foreground focus-ring data-[state=open]:bg-primary/20 data-[state=open]:text-foreground data-[state=open]:ring-primary after:absolute after:-inset-3 after:content-['']",
            className,
          )}
        >
          ?
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        collisionPadding={12}
        onPointerEnter={hoverOpen}
        onPointerLeave={hoverClose}
        // Opened by hover: focus stays where it was.
        onOpenAutoFocus={(event) => event.preventDefault()}
        className={cn(
          "z-[93] w-[min(19rem,calc(100vw-2rem))] rounded-xl px-3 py-2.5 text-xs leading-relaxed text-muted-foreground",
          contentClassName,
        )}
      >
        <p className="mb-1 text-[12.5px] font-semibold text-foreground">{label}</p>
        {children}
      </PopoverContent>
    </Popover>
  );
}
