/**
 * Who is on stage: its portrait and name, opening onto all of them.
 *
 * The shared Popover with a radio group inside. The keys are its own, since
 * the app has no radio group component: one stop for Tab, the arrows move and
 * choose, as in any radio group.
 */
import { ChevronDown } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { characterName, characterPicture } from "@/features/avatar/lib/assets";
import { TILE } from "@/features/avatar/lib/barStyles";
import { CHARACTERS, type CharacterId } from "@/features/avatar/lib/engine/fluffs";
import { cn } from "@/shared/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

/** About half the width it stands in, in the middle of the space (px). */
const STANDS_IN = 130;

type CharacterPickerProps = {
  character: CharacterId;
  onPick: (id: CharacterId) => void;
};

export function CharacterPicker({ character, onPick }: CharacterPickerProps) {
  const { t } = useTranslation("avatar");
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const tileOf = (id: CharacterId) =>
    grid.current?.querySelector<HTMLElement>(`[data-character="${id}"]`);

  /** The menu lies over the one on stage (on a phone, or in a narrow space). */
  const hides = () => {
    const space = button.current?.closest(".avatar-space")?.getBoundingClientRect();
    const menu = grid.current?.getBoundingClientRect();
    return !space || !menu || menu.right > space.left + space.width / 2 - STANDS_IN;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const columns = getComputedStyle(grid.current!).gridTemplateColumns.split(" ").length;
    const by = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[event.key];
    if (!by) return;
    event.preventDefault();
    const count = CHARACTERS.length;
    const next = CHARACTERS[(CHARACTERS.indexOf(character) + by + count) % count];
    onPick(next);
    tileOf(next)?.focus();
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          ref={button}
          type="button"
          aria-label={t("character.change", { name: characterName(character) })}
          className={cn(
            TILE,
            "avatar-who touch-hit relative flex h-9 items-center gap-1.5 pl-1 pr-2",
          )}
        >
          <img src={characterPicture(character)} alt="" className="size-8 object-contain" />
          <span className="text-sm font-semibold">{characterName(character)}</span>
          <ChevronDown
            size={15}
            className={cn("text-muted-foreground transition-transform", open && "rotate-180")}
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          tileOf(character)?.focus();
        }}
        className="max-h-[min(34rem,var(--radix-popover-content-available-height))] w-[21.5rem] max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain p-2 sm:w-[30rem]"
      >
        <div
          ref={grid}
          role="radiogroup"
          aria-label={t("character.label")}
          onKeyDown={onKeyDown}
          className="grid grid-cols-4 gap-1 sm:grid-cols-6"
        >
          {CHARACTERS.map((id) => {
            const on = character === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={on ? 0 : -1}
                data-character={id}
                onClick={() => {
                  onPick(id);
                  if (hides()) setOpen(false);
                }}
                className={cn(
                  TILE,
                  "group flex flex-col items-center gap-0.5 px-1 pb-1.5 pt-1",
                  on && "border-primary bg-primary/10",
                )}
              >
                <img
                  src={characterPicture(id)}
                  alt=""
                  className="aspect-square w-full object-contain transition-transform duration-200 ease-out motion-safe:[@media(hover:hover)]:group-hover:-translate-y-0.5 motion-safe:[@media(hover:hover)]:group-hover:scale-105"
                />
                <span className={cn("text-xs", on ? "font-semibold" : "text-muted-foreground")}>
                  {characterName(id)}
                </span>
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
