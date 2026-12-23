import { Shirt, X } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { CharacterPicker } from "@/features/avatar/components/avatar_parts/CharacterPicker";
import type { CharacterId } from "@/features/avatar/lib/engine/fluffs";
import { GLASSES, HATS, type Look } from "@/features/avatar/lib/engine/wardrobe";
import { cn } from "@/shared/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { Skeleton } from "@/shared/ui/skeleton";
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
      <CharacterPicker character={character} onPick={onPick} />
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
          <Shelf title={t("wardrobe.hat")}>
            {HATS.map((id) => (
              <Choice
                key={id}
                label={t(`wardrobe.hats.${id}`)}
                art={art[`hat-${id}`]}
                bare={id === "none"}
                on={look.hat === id}
                onPick={() => onWear({ hat: id })}
              />
            ))}
          </Shelf>
          <Shelf title={t("wardrobe.glasses")}>
            {GLASSES.map((id) => (
              <Choice
                key={id}
                label={t(`wardrobe.glassesKinds.${id}`)}
                art={art[`glasses-${id}`]}
                bare={id === "none"}
                on={look.glasses === id}
                onPick={() => onWear({ glasses: id })}
              />
            ))}
          </Shelf>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function Shelf({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title}>
      <p className="mb-1.5 px-0.5 text-xs font-semibold text-muted-foreground">{title}</p>
      <div className="grid grid-cols-4 gap-1">{children}</div>
    </div>
  );
}

type ChoiceProps = { label: string; on: boolean; onPick: () => void };

function Choice({ label, art, bare, on, onPick }: ChoiceProps & { art?: string; bare: boolean }) {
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
      {bare ? <X size={18} className="text-muted-foreground" /> : null}
      {art ? <img src={art} alt="" className="size-full object-contain" /> : null}
      {/* its picture is on its way */}
      {!bare && !art ? <Skeleton className="size-3/4 rounded-lg" /> : null}
    </button>
  );
}
