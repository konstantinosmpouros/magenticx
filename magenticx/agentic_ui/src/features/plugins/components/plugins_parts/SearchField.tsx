import { Search, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";

/** The Plugins header's search: one quiet pill, "Search plugins" (on a phone, opened from an icon). */
export function SearchField({
  value,
  onChange,
  autoFocus,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
  className?: string;
}) {
  const { t } = useTranslation("plugins");
  return (
    <label
      data-tour="plugins-search"
      className={cn(
        "flex h-9 min-w-0 items-center gap-2 rounded-full border border-border/70 bg-background px-3 transition-[border-color,box-shadow] focus-within:border-primary/55 focus-within:shadow-[0_0_0_3px_hsl(var(--primary)/0.12)] [@media(pointer:coarse)]:h-11",
        className,
      )}
    >
      <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <input
        type="search"
        value={value}
        // Opened from the phone's search icon: the field is what the user asked for.
        autoFocus={autoFocus}
        onChange={(event) => onChange(event.target.value)}
        placeholder={t("page.search")}
        aria-label={t("page.search")}
        className="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
      />
      {value ? (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label={t("search.clear")}
          className="relative rounded-md p-0.5 text-muted-foreground hover:text-foreground focus-ring after:absolute after:-inset-2 after:content-['']"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      ) : null}
    </label>
  );
}
