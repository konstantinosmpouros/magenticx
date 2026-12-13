import { Sparkles } from "lucide-react";

import { cn } from "@/shared/lib/utils";

/** A skill's tile: the app's skill mark (Sparkles, as on an agent's Skills tab) on a quiet plate. */
export function SkillTile({ size = "md" }: { size?: "md" | "xl" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center bg-muted text-muted-foreground ring-1 ring-inset ring-border/60",
        size === "xl" ? "h-14 w-14 rounded-2xl" : "h-10 w-10 rounded-xl",
      )}
    >
      <Sparkles className={size === "xl" ? "h-7 w-7" : "h-[18px] w-[18px]"} />
    </span>
  );
}
