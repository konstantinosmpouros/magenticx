import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import { SoftPanel } from "@/shared/ui/surfaces";
import { cn } from "@/shared/lib/utils";

/** An inner page's aside rows (a server's or a skill's): one quiet group, a hairline between rows. */
export function AsideRows({ children }: { children: ReactNode }) {
  return <SoftPanel className="divide-y divide-border/40 overflow-hidden">{children}</SoftPanel>;
}

/** One aside row: a label, and its value at the right. */
export function AsideLine({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2.5">
      <span className="shrink-0 text-[13px] text-muted-foreground">{label}</span>
      <span
        className={cn(
          "min-w-0 truncate text-right text-[13px] font-medium text-foreground",
          mono && "font-mono text-[12px]",
        )}
      >
        {children}
      </span>
    </div>
  );
}

/** A security row: an icon, what holds, and why. */
export function SecurityRow({ icon: Icon, title, text }: { icon: LucideIcon; title: string; text: string }) {
  return (
    <div className="flex items-start gap-3 px-4 py-3">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-foreground">{title}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{text}</p>
      </div>
    </div>
  );
}
