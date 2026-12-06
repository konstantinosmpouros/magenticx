import { useState } from "react";
import { Search } from "lucide-react";

import {
  SHORTCUTS,
  detectShortcutPlatform,
  getShortcutLabel,
  type ShortcutPlatform,
} from "@/shared/lib/shortcuts";
import { Input } from "@/shared/ui/input";
import { ScrollArea } from "@/shared/ui/scroll-area";
import { PremiumModalShell } from "@/shared/ui/premium-modal-shell";
import ShortcutsTab from "./profile_parts/ShortcutsTab";
import { Segmented } from "./profile_parts/usage/UsageParts";

/**
 * ShortcutsPanel — the dedicated Keyboard shortcuts modal, opened from the
 * sidebar profile menu (Help → Keyboard shortcuts) and the Alt+/ shortcut.
 * Deliberately its own surface, not a settings section: it's a reference
 * page, not a preference. The header holds the title, how to open it again
 * and the Mac / Windows switch; the search box stays put above the list,
 * which scrolls on its own (ShortcutsTab).
 */
type ShortcutsPanelProps = {
  open: boolean;
  onClose: () => void;
};

const PLATFORM_OPTIONS: { value: ShortcutPlatform; label: string }[] = [
  { value: "mac", label: "Mac" },
  { value: "win", label: "Windows" },
];

const OPEN_SHORTCUT = SHORTCUTS.find((shortcut) => shortcut.id === "shortcuts.open");

export default function ShortcutsPanel({ open, onClose }: ShortcutsPanelProps) {
  const [platform, setPlatform] = useState<ShortcutPlatform>(() => detectShortcutPlatform());
  const [query, setQuery] = useState("");
  const openLabel = OPEN_SHORTCUT ? getShortcutLabel(OPEN_SHORTCUT, platform) : null;

  return (
    <PremiumModalShell
      open={open}
      onClose={onClose}
      closeLabel="Close keyboard shortcuts"
      className="max-w-2xl"
    >
      <div className="flex h-[min(40rem,85vh)] flex-col">
        {/* pr-16 keeps the switch clear of the shell's close button (top-right). */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-5 pb-3 pr-16 pt-5 sm:px-7 sm:pr-16">
          <div className="min-w-0">
            <h3 className="text-xl font-semibold leading-tight tracking-tight text-foreground">
              Keyboard shortcuts
            </h3>
            {openLabel ? (
              <p className="mt-1 text-[13px] text-muted-foreground">
                Press {openLabel} anywhere to open this.
              </p>
            ) : null}
          </div>
          <Segmented
            label="Key labels for"
            options={PLATFORM_OPTIONS}
            value={platform}
            onChange={setPlatform}
            size="sm"
          />
        </div>
        <div className="border-b border-border/40 px-5 pb-4 sm:px-7">
          <label className="relative block">
            <span className="sr-only">Search shortcuts</span>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              type="search"
              aria-label="Search shortcuts"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search shortcuts"
              maxLength={60}
              className="h-9 rounded-xl border-border/60 bg-background/60 pl-8 text-sm"
            />
          </label>
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <div className="px-5 py-5 sm:px-7">
            <ShortcutsTab platform={platform} query={query} />
          </div>
        </ScrollArea>
      </div>
    </PremiumModalShell>
  );
}
