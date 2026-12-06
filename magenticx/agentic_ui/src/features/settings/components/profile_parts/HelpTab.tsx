import type { ReactNode } from "react";
import { ArrowUpRight, ChevronRight, Keyboard } from "lucide-react";

import { SoftPanel } from "@/shared/ui/surfaces";

// The Help modal's content, kept minimal like Settings: the ways to get help
// that actually lead somewhere (today the keyboard shortcuts; a support row
// comes back once there is an address to write to), then the legal pages,
// which open in a new tab.

const LEGAL: { title: string; hint: string; href: string }[] = [
  { title: "Terms & Conditions", hint: "The terms for using mAgenticX", href: "/terms" },
  { title: "Privacy Policy", hint: "What we collect, and how we protect it", href: "/privacy" },
];

const ROW =
  "flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60";

/** One row's words: a title and a muted hint under it. */
function RowText({ title, hint }: { title: string; hint: ReactNode }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block text-[13.5px] font-medium text-foreground">{title}</span>
      <span className="block text-xs text-muted-foreground">{hint}</span>
    </span>
  );
}

export default function HelpTab({ onOpenShortcuts }: { onOpenShortcuts: () => void }) {
  return (
    <div className="space-y-6">
      <SoftPanel className="divide-y divide-border/40 overflow-hidden">
        <button type="button" onClick={onOpenShortcuts} className={ROW}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-background/70 text-foreground">
            <Keyboard className="size-4" aria-hidden />
          </span>
          <RowText title="Keyboard shortcuts" hint="Alt+/ · every shortcut in one list" />
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </SoftPanel>

      <section className="space-y-2">
        <p className="px-0.5 text-[11px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">Legal</p>
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          {LEGAL.map((page) => (
            <a
              key={page.href}
              href={page.href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${page.title} (opens in a new tab)`}
              className={ROW}
            >
              <RowText title={page.title} hint={page.hint} />
              <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </a>
          ))}
        </SoftPanel>
      </section>
    </div>
  );
}
