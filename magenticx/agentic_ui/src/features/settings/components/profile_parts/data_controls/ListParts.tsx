import type { ReactNode } from "react";
import { Search } from "lucide-react";

import { SoftPanel } from "@/shared/ui/surfaces";
import type { useFormatters } from "@/shared/hooks/useFormatters";

/** The search box at the top of Archived chats and Shared links. */
export function ListSearch({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="relative">
      <Search
        size={14}
        aria-hidden
        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
      />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={200}
        placeholder={label}
        aria-label={label}
        className="h-9 w-full rounded-xl border border-border/60 bg-background/60 pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus-ring [@media(pointer:coarse)]:h-11"
      />
    </div>
  );
}

/** What stands where the rows would be when there are none. */
export function ListEmpty({ children }: { children: ReactNode }) {
  return (
    <SoftPanel className="px-4 py-4">
      <p className="text-[12.5px] text-muted-foreground">{children}</p>
    </SoftPanel>
  );
}

const HALF_A_YEAR_MS = 183 * 24 * 60 * 60 * 1000;

/** "Dec 21", with the year only when it is half a year away or more. */
export function shortDate(format: ReturnType<typeof useFormatters>, value: Date | string): string {
  const near = Math.abs(new Date(value).getTime() - Date.now()) < HALF_A_YEAR_MS;
  return format.date(value, near ? { month: "short", day: "numeric" } : undefined);
}
