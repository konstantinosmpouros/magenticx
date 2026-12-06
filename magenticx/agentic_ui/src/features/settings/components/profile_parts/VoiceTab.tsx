import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronsUpDown } from "lucide-react";

import { VoiceSelectorPreview } from "@/shared/ui/ai-elements/voice-selector";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/shared/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { cn, normalizeRealtimeVoice, normalizeVoiceModeLanguage } from "@/shared/lib/utils";
import {
  REALTIME_VOICES,
  VOICE_MODE_LANGUAGES,
  type RealtimeVoice,
  type VoiceModeLanguage,
} from "@/shared/lib/consts";
import { generateReadAloudPreviewAudio } from "@/shared/lib/api";
import type { UserPreferences, UserProfile } from "@/shared/lib/types";
import { InfoCard, SoftPanel } from "@/shared/ui/surfaces";
import { VoiceGenderIcon } from "./icons";
import { PREMIUM_MENU_CLASS } from "@/shared/ui/premium-modal-shell";

/**
 * VoiceTab — how agents sound, kept minimal like the other tabs: the
 * realtime voice (each previewed with ▶ before choosing) and the voice-mode
 * language, both picked like the search model (an outlined field opening a
 * searchable list); both persist as user preferences.
 */
type VoiceTabProps = {
  user: UserProfile | null;
  userPreferences: UserPreferences;
  preferencesSaving?: boolean;
  onSelectVoiceModeVoice?: (voice: RealtimeVoice) => void;
  onSelectVoiceModeLanguage?: (language: VoiceModeLanguage) => void;
};

export default function VoiceTab({
  user,
  userPreferences,
  preferencesSaving = false,
  onSelectVoiceModeVoice,
  onSelectVoiceModeLanguage,
}: VoiceTabProps) {
  const [voiceSelectorOpen, setVoiceSelectorOpen] = useState(false);
  const [languageSelectorOpen, setLanguageSelectorOpen] = useState(false);
  const [previewLoadingVoice, setPreviewLoadingVoice] = useState<RealtimeVoice | null>(null);
  const [previewPlayingVoice, setPreviewPlayingVoice] = useState<RealtimeVoice | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewAudioUrlRef = useRef<string | null>(null);

  const voiceModeVoice = normalizeRealtimeVoice(userPreferences?.voiceModeVoice);
  const selectedVoiceModeVoice =
    REALTIME_VOICES.find((voice) => voice.id === voiceModeVoice) ?? REALTIME_VOICES[0];
  const voiceModeLanguage = normalizeVoiceModeLanguage(userPreferences?.voiceModeLanguage);
  const selectedLanguage =
    VOICE_MODE_LANGUAGES.find((language) => language.id === voiceModeLanguage) ??
    VOICE_MODE_LANGUAGES[0];

  const clearVoicePreview = useCallback(() => {
    previewAudioRef.current?.pause();
    previewAudioRef.current = null;
    if (previewAudioUrlRef.current) {
      URL.revokeObjectURL(previewAudioUrlRef.current);
      previewAudioUrlRef.current = null;
    }
    setPreviewPlayingVoice(null);
  }, []);

  useEffect(() => () => clearVoicePreview(), [clearVoicePreview]);

  const handlePreviewVoice = async (voice: RealtimeVoice) => {
    if (!user?.id) return;
    if (previewPlayingVoice === voice) {
      clearVoicePreview();
      return;
    }

    clearVoicePreview();
    setPreviewLoadingVoice(voice);

    try {
      const audioBlob = await generateReadAloudPreviewAudio(
        user.id,
        voice,
        "Hey! I am your AI speaker.",
      );
      const audioUrl = URL.createObjectURL(audioBlob);
      const audio = new Audio(audioUrl);
      previewAudioUrlRef.current = audioUrl;
      previewAudioRef.current = audio;
      audio.onended = clearVoicePreview;
      audio.onerror = clearVoicePreview;
      setPreviewPlayingVoice(voice);
      await audio.play();
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error("Failed to preview read-aloud voice:", error);
      }
      clearVoicePreview();
    } finally {
      setPreviewLoadingVoice(null);
    }
  };

  return (
    <div className="space-y-6">
      <InfoCard title="Voice mode">
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          <SettingRow title="Voice" hint="Used in voice mode and read aloud">
            <SearchPicker
              label="Voice"
              open={voiceSelectorOpen}
              onOpenChange={(open) => {
                setVoiceSelectorOpen(open);
                if (!open) clearVoicePreview();
              }}
              disabled={preferencesSaving}
              shown={selectedVoiceModeVoice.label}
              shownMeta={selectedVoiceModeVoice.description}
              placeholder="Search voices"
              empty="No voice found."
            >
              {REALTIME_VOICES.map((voice) => {
                const isSelected = voice.id === voiceModeVoice;
                return (
                  <CommandItem
                    key={voice.id}
                    value={`${voice.label} ${voice.description}`}
                    onSelect={() => {
                      setVoiceSelectorOpen(false);
                      clearVoicePreview();
                      onSelectVoiceModeVoice?.(normalizeRealtimeVoice(voice.id));
                    }}
                    className="gap-2.5 rounded-lg px-2.5 py-2"
                  >
                    {/* Hear it before choosing: its own button, so it never picks the voice. */}
                    <VoiceSelectorPreview
                      loading={previewLoadingVoice === voice.id}
                      playing={previewPlayingVoice === voice.id}
                      onPlay={() => handlePreviewVoice(voice.id)}
                      className="size-6 shrink-0 rounded-md border border-border/60 bg-muted/40 text-muted-foreground hover:bg-muted/60"
                    />
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{voice.label}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{voice.description}</span>
                    <span title={voice.gender === "female" ? "Female voice" : "Male voice"} className="text-muted-foreground">
                      <VoiceGenderIcon gender={voice.gender} className="h-3.5 w-3.5" />
                    </span>
                    <Check aria-hidden className={cn("size-4 shrink-0 text-primary", isSelected ? "opacity-100" : "opacity-0")} />
                  </CommandItem>
                );
              })}
            </SearchPicker>
          </SettingRow>
          <SettingRow title="Starting language" hint="Voice mode starts in it, then follows you">
            <SearchPicker
              label="Starting language"
              open={languageSelectorOpen}
              onOpenChange={setLanguageSelectorOpen}
              disabled={preferencesSaving}
              shown={selectedLanguage.label}
              shownMeta={selectedLanguage.native !== selectedLanguage.label ? selectedLanguage.native : undefined}
              placeholder="Search languages"
              empty="No language found."
            >
              {VOICE_MODE_LANGUAGES.map((language) => {
                const isSelected = language.id === voiceModeLanguage;
                return (
                  <CommandItem
                    key={language.id}
                    value={`${language.label} ${language.native}`}
                    onSelect={() => {
                      setLanguageSelectorOpen(false);
                      onSelectVoiceModeLanguage?.(normalizeVoiceModeLanguage(language.id));
                    }}
                    className="gap-2.5 rounded-lg px-2.5 py-2"
                  >
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{language.label}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{language.native}</span>
                    <Check aria-hidden className={cn("size-4 shrink-0 text-primary", isSelected ? "opacity-100" : "opacity-0")} />
                  </CommandItem>
                );
              })}
            </SearchPicker>
          </SettingRow>
        </SoftPanel>
      </InfoCard>
    </div>
  );
}

/** A row of the card: the setting's name and one-line hint, its control on the right (under it on a phone). */
function SettingRow({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <p className="text-[13.5px] font-medium text-foreground">{title}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
      </div>
      {children}
    </div>
  );
}

/**
 * The Search model picker's look (shared/ui/model-picker): an outlined field
 * with the choice and its line, ⇅ at the end, opening a searchable list under
 * it (a Popover + Command). Its items are the caller's.
 */
function SearchPicker({
  label,
  open,
  onOpenChange,
  disabled,
  shown,
  shownMeta,
  placeholder,
  empty,
  children,
}: {
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled?: boolean;
  shown: string;
  shownMeta?: string;
  placeholder: string;
  empty: string;
  children: ReactNode;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-label={`${label}: ${shown}`}
          disabled={disabled}
          className="flex min-h-10 w-full min-w-0 items-center gap-2.5 rounded-xl border border-border/70 bg-background/70 px-3 py-1.5 text-left text-sm text-foreground transition-[border-color,box-shadow] hover:border-foreground/25 focus-ring data-[state=open]:border-primary/50 disabled:cursor-not-allowed disabled:opacity-60 sm:w-64 sm:shrink-0 [@media(pointer:coarse)]:min-h-11"
        >
          <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
            <span className="truncate font-medium">{shown}</span>
            {shownMeta ? <span className="shrink-0 text-xs text-muted-foreground">{shownMeta}</span> : null}
          </span>
          <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-60" aria-hidden />
        </button>
      </PopoverTrigger>
      {/* `dark` and above the panel: the Settings shell is dark in every theme. */}
      <PopoverContent
        align="end"
        collisionPadding={12}
        className={`${PREMIUM_MENU_CLASS} z-[93] w-[min(22rem,calc(100vw-2rem))] min-w-[var(--radix-popover-trigger-width)] overflow-hidden p-0`}
      >
        <Command className="bg-popover">
          <CommandInput placeholder={placeholder} />
          <CommandList className="max-h-[min(22rem,50vh)] p-1">
            <CommandEmpty>{empty}</CommandEmpty>
            {children}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
