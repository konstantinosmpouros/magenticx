import type { ReactNode } from "react";
import type { ParseKeys } from "i18next";
import { ArrowUpRight, BookOpen, ChevronRight, Keyboard } from "lucide-react";
import { useTranslation } from "react-i18next";

import { PRODUCT_NAME } from "@/shared/lib/consts";

import { SoftPanel } from "@/shared/ui/surfaces";

// The Help modal's content, kept minimal like Settings: the ways to get help
// that actually lead somewhere (the documentation and the keyboard shortcuts),
// then the legal pages. The documentation and the legal pages open in a new tab.

// The rows' words are "settings" keys; the legal pages themselves stay English.
const LEGAL: { titleKey: ParseKeys<"settings">; hint: ParseKeys<"settings">; href: string }[] = [
  { titleKey: "helpTab.terms", hint: "helpTab.termsHint", href: "/terms" },
  { titleKey: "helpTab.privacy", hint: "helpTab.privacyHint", href: "/privacy" },
  { titleKey: "helpTab.cookies", hint: "helpTab.cookiesHint", href: "/cookies" },
  { titleKey: "helpTab.deleteAccount", hint: "helpTab.deleteAccountHint", href: "/delete-account" },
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
  const { t } = useTranslation("settings");
  return (
    <div className="space-y-6">
      <SoftPanel className="divide-y divide-border/40 overflow-hidden">
        {/* A static site beside the app, not one of its routes: a plain link. */}
        <a
          href="/docs"
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t("helpTab.newTab", { title: t("helpTab.documentation") })}
          className={ROW}
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-background/70 text-foreground">
            <BookOpen className="size-4" aria-hidden />
          </span>
          <RowText title={t("helpTab.documentation")} hint={t("helpTab.documentationHint")} />
          <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </a>
        <button type="button" onClick={onOpenShortcuts} className={ROW}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-background/70 text-foreground">
            <Keyboard className="size-4" aria-hidden />
          </span>
          <RowText title={t("helpTab.shortcuts")} hint={t("helpTab.shortcutsHint")} />
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </SoftPanel>

      <section className="space-y-2">
        <p className="px-0.5 text-[11px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">{t("helpTab.legal")}</p>
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          {LEGAL.map((page) => (
            <a
              key={page.href}
              href={page.href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t("helpTab.newTab", { title: t(page.titleKey) })}
              className={ROW}
            >
              <RowText title={t(page.titleKey)} hint={t(page.hint, { product: PRODUCT_NAME })} />
              <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </a>
          ))}
        </SoftPanel>
      </section>
    </div>
  );
}
