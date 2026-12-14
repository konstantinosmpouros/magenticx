import { Flag, Zap } from "lucide-react";

import { cn } from "@/shared/lib/utils";

/** "Blank workflow"'s picture: a trigger, a "+" to add a step, the end flag — in the agent start card's graph style. */
export function BlankWorkflowArt() {
  const card = "absolute rounded-xl border border-border/80 bg-card shadow-[0_6px_16px_-10px_hsl(var(--foreground)/0.35)]";
  return (
    <div className="relative h-32 w-64">
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 256 128" fill="none">
        <path d="M110 64 H140 M156 64 H190" stroke="hsl(var(--primary) / 0.38)" strokeWidth="1.5" />
      </svg>
      <div className={cn(card, "left-[10px] top-[51px] flex h-[26px] w-[100px] items-center gap-1.5 border-primary/50 px-2")}>
        <span className="flex h-3.5 w-3.5 items-center justify-center rounded-md bg-primary/30 text-primary">
          <Zap className="h-2.5 w-2.5" />
        </span>
        <span className="h-1.5 w-12 rounded-full bg-foreground/25" />
      </div>
      <div
        className="absolute flex h-[16px] w-[16px] items-center justify-center rounded-full border border-primary/40 bg-card text-[11px] font-semibold leading-none text-primary"
        style={{ left: 140, top: 56 }}
      >
        +
      </div>
      <div className={cn(card, "left-[190px] top-[51px] flex h-[26px] w-[26px] items-center justify-center rounded-full text-muted-foreground")}>
        <Flag className="h-3 w-3" />
      </div>
    </div>
  );
}
