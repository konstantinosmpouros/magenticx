/**
 * A page toolbar's icon button — search, filter, sort — with its name in a
 * tooltip and a dot while the tool is set to something (a filter on, a sort
 * changed). One look for every page's tools: the Automations toolbar and the
 * MCP catalogue's filter use this same button, so a filter is the same icon
 * wherever it appears.
 *
 * Written here rather than taken from shadcn: it is a ghost `Button` plus a
 * tooltip and the set-dot, too small to warrant a variant of the shared
 * Button. It forwards its ref and props, so it can be a menu's trigger
 * (`DropdownMenuTrigger asChild`), and it takes the open menu's
 * `data-state=open` look.
 */
import * as React from "react";

import { cn } from "@/shared/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

// Its bare icons are 17px: three dots and a magnifier read light at 16.
const TOOLBAR_BUTTON =
  "relative inline-flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors focus-ring supports-[hover:hover]:hover:bg-[hsl(var(--hover-surface))] supports-[hover:hover]:hover:text-foreground data-[state=open]:bg-[hsl(var(--hover-surface))] data-[state=open]:text-foreground [@media(pointer:coarse)]:size-11";

export const ToolbarButton = React.forwardRef<
  HTMLButtonElement,
  React.ComponentPropsWithoutRef<"button"> & { label: string; marked?: boolean }
>(({ label, marked = false, className, children, ...props }, ref) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <button
        ref={ref}
        type="button"
        aria-label={label}
        className={cn(TOOLBAR_BUTTON, marked && "text-foreground", className)}
        {...props}
      >
        {children}
        {marked ? (
          <span aria-hidden className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-primary ring-2 ring-background" />
        ) : null}
      </button>
    </TooltipTrigger>
    <TooltipContent side="bottom" className="text-xs">
      {label}
    </TooltipContent>
  </Tooltip>
));
ToolbarButton.displayName = "ToolbarButton";
