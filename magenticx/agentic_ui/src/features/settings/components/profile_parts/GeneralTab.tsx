import { useTheme } from "next-themes";
import type { ParseKeys } from "i18next";
import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import type { UserPreferences } from "@/shared/lib/types";
import { THEMES, orbFor, themeFor, type ThemeDefinition } from "@/styles/theme/themes";
import { Companion } from "@/shared/ui/companion";
import { PrefToggleRow } from "./shared";
import { InfoCard, SoftPanel } from "@/shared/ui/surfaces";

/**
 * GeneralTab — how the app looks and how chats behave, kept minimal like
 * Providers. The themes (from the theme registry, src/styles/theme/themes.ts)
 * are tiny copies of the app in each theme: its background, sidebar with the
 * pet where the logo sits, a message in its accent, the composer. Then the
 * chat switches in one quiet card.
 */

type ThemeChoice = {
  id: string;
  label: string;
  description: string;
  dark: boolean;
  preview: ThemeDefinition["preview"];
  /** The card's preview: the theme's background lit by two of its swatches. */
  background: string;
  swatches: string[];
};

type SettingsKey = ParseKeys<"settings">;

/** A theme's name and words in the interface language; the registry's English is the fallback. */
const themeNameKey = (id: string) => `general.themes.${id}.name` as SettingsKey;
const themeDescriptionKey = (id: string) => `general.themes.${id}.description` as SettingsKey;

const swatch = (id: string, n: number, alpha?: number) =>
  `hsl(var(--${id}-${n})${alpha === undefined ? "" : ` / ${alpha}`})`;

const THEME_CHOICES: ThemeChoice[] = THEMES.map((theme) => ({
  id: theme.id,
  label: theme.label,
  description: theme.description,
  dark: theme.mode === "dark",
  preview: theme.preview,
  background: [
    `radial-gradient(circle at 78% 22%, ${swatch(theme.id, 3, 0.35)}, transparent 55%)`,
    `radial-gradient(circle at 18% 88%, ${swatch(theme.id, 1, 0.28)}, transparent 50%)`,
    theme.preview.background,
  ].join(", "),
  swatches: [1, 2, 3, 4].map((n) => swatch(theme.id, n)),
}));

/**
 * A theme as a tiny copy of the app: the sidebar (the pet where the logo
 * sits, New chat, the list), and the chat (a message in the theme's accent,
 * the answer, the composer). Decorative: the button around it is named.
 */
function ThemeWindow({ choice }: { choice: ThemeChoice }) {
  const { preview, dark } = choice;
  // The lines and outlines: the theme's ink, faint.
  const ink = dark ? "rgba(255,255,255,0.16)" : "rgba(20,30,60,0.12)";
  const card = dark ? "rgba(255,255,255,0.08)" : "#ffffff";
  const line = (width: string) => (
    <span className="block h-1 rounded-full" style={{ width, background: ink }} />
  );
  return (
    <span
      aria-hidden
      className="flex h-full w-full overflow-hidden rounded-[inherit]"
      style={{ background: choice.background }}
    >
      <span
        className="flex w-[27%] shrink-0 flex-col gap-[5px] px-1.5 py-2"
        style={{ background: dark ? "rgba(255,255,255,0.05)" : `${preview.surface}b3` }}
      >
        <span className="mb-0.5 flex items-center gap-1">
          <Companion compact size={13} artwork={orbFor(choice.id)} className="shrink-0" />
          {line("54%")}
        </span>
        <span
          className="mb-0.5 flex h-[11px] items-center gap-[3px] rounded-[5px] px-1"
          style={{ background: card, boxShadow: `0 0 0 1px ${ink}` }}
        >
          <span className="size-[5px] rounded-[2px]" style={{ background: preview.accent }} />
          {line("50%")}
        </span>
        {line("62%")}
        {line("48%")}
        {line("56%")}
        <span
          className="mt-1 block h-1 w-[30%] rounded-full opacity-60"
          style={{ background: ink }}
        />
        {line("70%")}
        {line("52%")}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5 px-2.5 py-2">
        {line("30%")}
        <span
          className="mt-1 flex h-[13px] w-[44%] items-center self-end rounded-[7px] px-1.5"
          style={{ background: `${preview.accent}33` }}
        >
          <span
            className="block h-1 w-4/5 rounded-full opacity-60"
            style={{ background: preview.accent }}
          />
        </span>
        <span className="flex flex-col gap-1">
          {line("92%")}
          {line("80%")}
          {line("60%")}
        </span>
        <span
          className="mt-auto flex h-4 items-center rounded-[9px] pl-[7px] pr-[3px]"
          style={{ background: card, boxShadow: `0 0 0 1px ${ink}` }}
        >
          {line("40%")}
          <span
            className="ml-auto size-2.5 rounded-[4px]"
            style={{ background: dark ? "#ffffff" : "#0b0f19" }}
          />
        </span>
      </span>
    </span>
  );
}

type GeneralTabProps = {
  userPreferences: UserPreferences;
  preferencesSaving?: boolean;
  onToggleSuggestionsEnabled?: () => void;
  onToggleMessageTokenUsage?: () => void;
};

export default function GeneralTab({
  userPreferences,
  preferencesSaving = false,
  onToggleSuggestionsEnabled,
  onToggleMessageTokenUsage,
}: GeneralTabProps) {
  // A legacy "light"/"dark" marks the theme it maps to.
  const { t } = useTranslation("settings");
  const { theme, setTheme } = useTheme();
  const selected = themeFor(theme).id;

  const suggestionsEnabled = userPreferences?.suggestionsEnabled !== false;
  const showMessageTokenUsage = userPreferences?.showMessageTokenUsage === true;

  return (
    <div className="space-y-8">
      <InfoCard title={t("general.theme")}>
        {/* 3 × 2 on a wide screen, two per row on a phone. */}
        <div
          data-tour="settings-theme"
          className="grid grid-cols-2 gap-x-2.5 gap-y-4 sm:grid-cols-3 sm:gap-x-3.5"
        >
          {THEME_CHOICES.map((choice) => {
            const isActive = selected === choice.id;
            const name = t(themeNameKey(choice.id), { defaultValue: choice.label });
            const description = t(themeDescriptionKey(choice.id), { defaultValue: choice.description });
            return (
              <button
                key={choice.id}
                type="button"
                onClick={() => setTheme(choice.id)}
                aria-pressed={isActive}
                aria-label={t("general.themeLabel", { name, description })}
                className="group flex min-w-0 flex-col gap-2 rounded-xl text-left focus-ring"
              >
                <span
                  className={cn(
                    "block h-[104px] w-full rounded-xl transition-[box-shadow,transform] duration-200 ease-out motion-safe:group-hover:-translate-y-0.5 motion-reduce:transition-none sm:h-[124px]",
                    isActive
                      ? "shadow-[0_0_0_2px_hsl(var(--primary)),0_0_0_6px_hsl(var(--primary)/0.22)]"
                      : "shadow-[0_0_0_1px_hsl(var(--border)/0.6)] group-hover:shadow-[0_0_0_1px_hsl(var(--border)),0_10px_24px_rgb(0_0_0/0.35)]",
                  )}
                >
                  <ThemeWindow choice={choice} />
                </span>
                <span
                  className={cn(
                    "flex min-w-0 items-center gap-1.5 px-0.5 text-[12.5px]",
                    isActive
                      ? "font-semibold text-foreground"
                      : "text-muted-foreground group-hover:text-foreground",
                  )}
                >
                  <span className="truncate">{name}</span>
                  {isActive ? (
                    <span
                      className="grid size-[15px] shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"
                      aria-hidden
                    >
                      <Check className="size-2.5" strokeWidth={3} />
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      </InfoCard>

      <InfoCard title={t("general.chat")}>
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          <PrefToggleRow
            title={t("general.suggestions")}
            description={t("general.suggestionsHint")}
            checked={suggestionsEnabled}
            disabled={preferencesSaving}
            onToggle={onToggleSuggestionsEnabled}
          />
          <PrefToggleRow
            title={t("general.tokenUsage")}
            description={t("general.tokenUsageHint")}
            checked={showMessageTokenUsage}
            disabled={preferencesSaving}
            onToggle={onToggleMessageTokenUsage}
          />
        </SoftPanel>
      </InfoCard>
    </div>
  );
}
