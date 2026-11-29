/**
 * Checkbox: shadcn/ui's Checkbox (`npx shadcn@latest view checkbox`, Radix
 * `@radix-ui/react-checkbox`), brought in and made ours, in place of the
 * browser's native `<input type="checkbox">`.
 *
 * What changed from the shadcn copy: the unticked box is the app's field
 * (`border-input` on `bg-background`, the border warming to the primary on
 * hover) rather than an always-primary outline; ticked, it fills with the
 * primary and the tick pops in (150ms scale and fade, a fade only under
 * reduced motion); our `.focus-ring`; a 5px radius that sits with the
 * rounded-lg rows it lives in. Size it with `size-*` at the call site.
 *
 * It renders a `<button role="checkbox">`, which is labelable: a wrapping
 * `<label>` (the rows in the builder lists) or a `<label htmlFor>` still names
 * and toggles it. Its hit area is the call site's row or wrapper (44px on a
 * coarse pointer), not the 16px box.
 */
import * as React from "react";
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import { Check } from "lucide-react";

import { cn } from "@/shared/lib/utils";

const Checkbox = React.forwardRef<
  React.ElementRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, ...props }, ref) => (
  <CheckboxPrimitive.Root
    ref={ref}
    className={cn(
      "peer grid size-4 shrink-0 place-content-center rounded-[5px] border border-input bg-background text-primary-foreground shadow-[inset_0_1px_0_hsl(var(--foreground)/0.03)] ring-offset-background transition-[background-color,border-color] duration-150 focus-ring focus-visible:ring-offset-1",
      "supports-[hover:hover]:hover:border-primary/60",
      "data-[state=checked]:border-primary data-[state=checked]:bg-primary",
      "disabled:cursor-not-allowed disabled:opacity-50 supports-[hover:hover]:disabled:hover:border-input",
      className,
    )}
    {...props}
  >
    <CheckboxPrimitive.Indicator className="grid place-content-center text-current data-[state=checked]:animate-in data-[state=checked]:fade-in-0 data-[state=checked]:zoom-in-50 data-[state=checked]:duration-150 motion-reduce:data-[state=checked]:zoom-in-100">
      <Check className="size-[0.7rem]" strokeWidth={3.25} aria-hidden />
    </CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>
));
Checkbox.displayName = CheckboxPrimitive.Root.displayName;

export { Checkbox };
