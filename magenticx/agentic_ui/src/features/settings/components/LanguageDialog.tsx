import { useState } from "react";
import { Check, Languages, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/shared/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";
import { toast } from "@/shared/hooks/use-toast";
import { UiLanguageSaveError, useUiLanguage } from "@/shared/hooks/useUiLanguage";
import { UI_LANGUAGES, uiLanguageInfo } from "@/shared/lib/consts";
import { currentIntlLocale } from "@/shared/lib/i18n";
import { browserUiLanguage } from "@/shared/lib/i18n/detect";
import type { UiLanguageChoice } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";

/**
 * LanguageDialog — the small centred dialog that picks the interface language
 * (plan 54), opened from the account menu's Language row and the login page.
 *
 * Built from the shared shadcn `Dialog` and `Command` (cmdk: type to filter,
 * arrow keys, Enter), laid out like the chat's agent picker: a search bar,
 * then one row per language with a quiet tile, its own name, its name in the
 * language on screen, and a check on the current one. No flags: a flag is a
 * country, and most languages are spoken in many (the common practice of
 * Apple, Google, Stripe and Notion pickers). A pick applies at once — the new
 * language loads first, so the UI never switches half-way — and the dialog
 * closes. Signed in, the pick is saved to the account too.
 */
type LanguageDialogProps = {
  open: boolean;
  onClose: () => void;
  /** The signed-in user, or null on the login page (the pick stays on this device until sign-in). */
  userId: string | null;
};

/** A language's name in the language on screen ("Greek" / "Ελληνικά"); the registry's English name where Intl.DisplayNames is missing. */
function languageNamer(locale: string): (code: string, fallback: string) => string {
  try {
    const names = new Intl.DisplayNames([locale], { type: "language" });
    return (code, fallback) => names.of(code) ?? fallback;
  } catch {
    return (_code, fallback) => fallback;
  }
}

// Rows keep desktop height on a phone; the invisible `after:` box makes the
// touch target 44px without growing the row (mobile keeps desktop density).
const ROW =
  "relative min-h-9 cursor-pointer gap-2.5 rounded-lg px-2.5 py-1.5 text-sm data-[selected=true]:bg-muted data-[selected=true]:text-foreground after:absolute after:inset-x-0 after:-inset-y-1 after:content-['']";

/** The square in front of every row: the language's code, or the Auto row's icon. */
const TILE =
  "flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border/60 bg-muted/60 text-muted-foreground";

export default function LanguageDialog({ open, onClose, userId }: LanguageDialogProps) {
  const { t } = useTranslation("settings");
  const { choice, select } = useUiLanguage(userId);
  const [pending, setPending] = useState<UiLanguageChoice | null>(null);
  const [query, setQuery] = useState("");
  // The dialog stays mounted while closed, so the search is cleared on the way out.
  const close = () => {
    setQuery("");
    onClose();
  };
  const browser = uiLanguageInfo(browserUiLanguage());
  const localName = languageNamer(currentIntlLocale());

  const pick = async (next: UiLanguageChoice) => {
    if (pending) return;
    if (next === choice) {
      close();
      return;
    }
    setPending(next);
    try {
      await select(next);
      close();
    } catch (error) {
      if (error instanceof UiLanguageSaveError) {
        // The language switched on this device; only the account copy failed.
        close();
        toast({
          title: t("languageDialog.savedLocallyTitle"),
          description: t("languageDialog.savedLocallyBody"),
        });
      } else {
        toast({
          title: t("languageDialog.failedTitle"),
          description: t("languageDialog.failedBody"),
          variant: "destructive",
        });
      }
    } finally {
      setPending(null);
    }
  };

  const mark = (value: UiLanguageChoice) =>
    pending === value ? (
      <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-hidden />
    ) : (
      <Check
        className={cn("h-3.5 w-3.5 text-primary", choice === value ? "opacity-100" : "opacity-0")}
        aria-hidden
      />
    );

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent className="max-w-[360px] gap-0 overflow-hidden p-0" aria-busy={pending ? true : undefined}>
        <div className="px-5 pb-3 pe-12 pt-5">
          <DialogTitle className="text-[17px] leading-tight">
            {t("languageDialog.title")}
          </DialogTitle>
          <DialogDescription className="mt-1 text-[13px] leading-snug">
            {t("languageDialog.description")}
          </DialogDescription>
        </div>
        <Command
          // The active row is highlighted when the dialog opens, so Enter keeps it.
          defaultValue={choice}
          loop
          className="rounded-none border-t border-border/60 bg-transparent"
        >
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={t("languageDialog.searchPlaceholder")}
            aria-label={t("languageDialog.searchAria")}
          />
          <CommandList
            aria-label={t("languageDialog.list")}
            // A fixed height, so the centred dialog keeps its place while the list filters.
            className="h-[min(55dvh,330px)] max-h-none p-1.5"
          >
            <CommandEmpty className="px-2.5 py-3 text-center text-xs text-muted-foreground">
              {t("languageDialog.noMatch", { query: query.trim() })}
            </CommandEmpty>
            <CommandGroup className="p-0">
              <CommandItem
                value="auto"
                keywords={[t("languageDialog.auto"), browser.nativeName, browser.englishName]}
                onSelect={() => void pick("auto")}
                aria-current={choice === "auto" ? "true" : undefined}
                className={ROW}
              >
                <span className={TILE} aria-hidden>
                  <Languages className="h-3.5 w-3.5" />
                </span>
                <span className="flex min-w-0 flex-1 items-baseline gap-2">
                  <span className={cn("truncate text-foreground", choice === "auto" && "font-medium")}>
                    {t("languageDialog.auto")}
                  </span>
                  <span className="truncate text-xs text-muted-foreground" lang={browser.code}>
                    {browser.nativeName}
                  </span>
                </span>
                {mark("auto")}
              </CommandItem>
            </CommandGroup>
            <CommandSeparator className="mx-1 my-1.5 bg-border/60" />
            <CommandGroup className="p-0">
              {UI_LANGUAGES.map((language) => {
                const name = localName(language.code, language.englishName);
                const current = choice === language.code;
                return (
                  <CommandItem
                    key={language.code}
                    value={language.code}
                    // Type-ahead finds a language by any of its names.
                    keywords={[language.nativeName, language.englishName, name]}
                    onSelect={() => void pick(language.code)}
                    aria-current={current ? "true" : undefined}
                    className={ROW}
                  >
                    {/* A language is not a country, so no flag: its code, as a quiet tile. */}
                    <span className={cn(TILE, "text-[10px] font-semibold uppercase tracking-wide")} aria-hidden>
                      {language.code}
                    </span>
                    <span className="flex min-w-0 flex-1 items-baseline gap-2">
                      <span
                        lang={language.code}
                        className={cn("truncate text-foreground", current && "font-medium")}
                      >
                        {language.nativeName}
                      </span>
                      {name !== language.nativeName ? (
                        <span className="truncate text-xs text-muted-foreground">{name}</span>
                      ) : null}
                    </span>
                    {mark(language.code)}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
