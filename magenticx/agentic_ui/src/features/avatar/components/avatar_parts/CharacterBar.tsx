import { Shirt, X } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { CHARACTER_NAMES, CHARACTER_PICTURES } from "@/features/avatar/lib/assets";
import { CHARACTERS, type CharacterId } from "@/features/avatar/lib/engine/avatar";
import { BODY_COLORS } from "@/features/avatar/lib/engine/materials";
import { GLASSES, HATS, type Look } from "@/features/avatar/lib/engine/wardrobe";
import { cn } from "@/shared/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { ToolbarButton } from "@/shared/ui/toolbar-button";

import { BAR, TILE } from "@/features/avatar/lib/barStyles";

type CharacterBarProps = {
  character: CharacterId;
  look: Look;
  /** Pictures of the clothes, by `hat-…` and `glasses-…` (useStageArt). */
  art: Record<string, string>;
  onNeedArt: () => void;
  onPick: (id: CharacterId) => void;
  onWear: (part: Partial<Look>) => void;
};

/** Who is on stage, and what it wears. */
export function CharacterBar({
  character,
  look,
  art,
  onNeedArt,
  onPick,
  onWear,
}: CharacterBarProps) {
  const { t } = useTranslation("avatar");
  return (
    <div className={cn(BAR, "flex items-center gap-1 p-1")}>
      <div role="radiogroup" aria-label={t("character.label")} className="flex items-center gap-1">
        {CHARACTERS.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={character === id}
            aria-label={CHARACTER_NAMES[id]}
            title={CHARACTER_NAMES[id]}
            onClick={() => onPick(id)}
            className={cn(
              "avatar-face touch-hit relative overflow-hidden rounded-full transition-[box-shadow,opacity] focus-ring",
              character === id
                ? "ring-2 ring-primary ring-offset-2 ring-offset-background"
                : "opacity-60 [@media(hover:hover)]:hover:opacity-100",
            )}
          >
            <img src={CHARACTER_PICTURES[id]} alt="" className="size-full object-cover" />
          </button>
        ))}
      </div>
      <span className="avatar-wide ml-1.5 text-sm font-semibold">{CHARACTER_NAMES[character]}</span>
      <Popover onOpenChange={(open) => open && onNeedArt()}>
        <PopoverTrigger asChild>
          <ToolbarButton label={t("character.wardrobe")}>
            <Shirt size={17} />
          </ToolbarButton>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="flex max-h-[70dvh] w-72 flex-col gap-3 overflow-y-auto p-3"
        >
          {/* A hood has no room for a hat. */}
          {character !== "umbro" ? (
            <Shelf title={t("wardrobe.hat")}>
              {HATS.map((id) => (
                <Choice
                  key={id}
                  label={t(`wardrobe.hats.${id}`)}
                  art={art[`hat-${id}`]}
                  on={look.hat === id}
                  onPick={() => onWear({ hat: id })}
                />
              ))}
            </Shelf>
          ) : null}
          <Shelf title={t("wardrobe.glasses")}>
            {GLASSES.map((id) => (
              <Choice
                key={id}
                label={t(`wardrobe.glassesKinds.${id}`)}
                art={art[`glasses-${id}`]}
                on={look.glasses === id}
                onPick={() => onWear({ glasses: id })}
              />
            ))}
          </Shelf>
          <Shelf title={t("wardrobe.color")} row>
            {BODY_COLORS[character].map((color, i) => (
              <Swatch
                key={color}
                label={t("wardrobe.colorNumber", { number: i + 1 })}
                on={look.color === i}
                onPick={() => onWear({ color: i })}
                style={{ background: color }}
              />
            ))}
          </Shelf>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function Shelf({ title, row, children }: { title: string; row?: boolean; children: ReactNode }) {
  return (
    <div role="group" aria-label={title}>
      <p className="mb-1.5 px-0.5 text-xs font-semibold text-muted-foreground">{title}</p>
      <div className={row ? "flex flex-wrap gap-2.5 px-1 pb-1" : "grid grid-cols-4 gap-1"}>
        {children}
      </div>
    </div>
  );
}

type ChoiceProps = { label: string; on: boolean; onPick: () => void };

function Choice({ label, art, on, onPick }: ChoiceProps & { art?: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={label}
      onClick={onPick}
      className={cn(
        TILE,
        "flex aspect-square items-center justify-center p-1",
        on && "border-primary bg-primary/10",
      )}
    >
      {art ? (
        <img src={art} alt="" className="size-full object-contain" />
      ) : (
        <X size={18} className="text-muted-foreground" />
      )}
    </button>
  );
}

function Swatch({ label, on, onPick, style }: ChoiceProps & { style: CSSProperties }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={label}
      onClick={onPick}
      style={style}
      className={cn(
        "touch-hit relative size-7 rounded-full border border-border focus-ring",
        on && "ring-2 ring-primary ring-offset-2 ring-offset-background",
      )}
    />
  );
}
