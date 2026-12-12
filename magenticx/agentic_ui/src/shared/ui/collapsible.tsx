import { createContext, forwardRef, useCallback, useContext, useState, type ComponentPropsWithoutRef, type ElementRef } from "react";
import * as CollapsiblePrimitive from "@radix-ui/react-collapsible";

import { Reveal } from "./reveal";

/**
 * shadcn's Radix Collapsible, with its content opening and closing as a height
 * animation (`Reveal`) instead of appearing at once. The root keeps the open
 * state (controlled or not) where the content can read it, because the content
 * stays mounted while it animates closed; Radix still owns the trigger, its
 * `aria-expanded` / `aria-controls` and the keyboard.
 */
const CollapsibleOpenContext = createContext(false);

const Collapsible = forwardRef<
  ElementRef<typeof CollapsiblePrimitive.Root>,
  ComponentPropsWithoutRef<typeof CollapsiblePrimitive.Root>
>(({ open, defaultOpen, onOpenChange, ...props }, ref) => {
  const [uncontrolled, setUncontrolled] = useState(defaultOpen ?? false);
  const isOpen = open ?? uncontrolled;
  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (open === undefined) setUncontrolled(next);
      onOpenChange?.(next);
    },
    [open, onOpenChange],
  );
  return (
    <CollapsibleOpenContext.Provider value={isOpen}>
      <CollapsiblePrimitive.Root ref={ref} open={isOpen} onOpenChange={handleOpenChange} {...props} />
    </CollapsibleOpenContext.Provider>
  );
});
Collapsible.displayName = "Collapsible";

const CollapsibleTrigger = CollapsiblePrimitive.CollapsibleTrigger;

/** The content: kept mounted (`forceMount`) inside the reveal, so it is visible while it folds away. */
const CollapsibleContent = forwardRef<
  ElementRef<typeof CollapsiblePrimitive.CollapsibleContent>,
  ComponentPropsWithoutRef<typeof CollapsiblePrimitive.CollapsibleContent>
>(({ forceMount: _forceMount, ...props }, ref) => {
  const open = useContext(CollapsibleOpenContext);
  return (
    <Reveal open={open}>
      <CollapsiblePrimitive.CollapsibleContent ref={ref} forceMount {...props} />
    </Reveal>
  );
});
CollapsibleContent.displayName = "CollapsibleContent";

export { Collapsible, CollapsibleTrigger, CollapsibleContent };
