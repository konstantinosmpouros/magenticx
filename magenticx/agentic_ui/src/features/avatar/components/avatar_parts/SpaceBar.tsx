import {
  Armchair,
  Building2,
  Fish,
  Hammer,
  LibraryBig,
  Moon,
  PersonStanding,
  Rocket,
  Snowflake,
  Sun,
  TreePalm,
  Trees,
  Volume2,
  VolumeX,
  type LucideIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { spacePicture } from "@/features/avatar/lib/assets";
import type { AvatarState } from "@/features/avatar/lib/engine/poses";
import { SPACE_IDS, type SpaceId, type Time } from "@/features/avatar/lib/engine/spaces";
import { cn } from "@/shared/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { ToolbarButton } from "@/shared/ui/toolbar-button";

import { BAR, TILE } from "@/features/avatar/lib/barStyles";

const SPACE_ICONS: Record<SpaceId, LucideIcon> = {
  room: Armchair,
  garden: Trees,
  beach: TreePalm,
  snow: Snowflake,
  space: Rocket,
  sea: Fish,
  roof: Building2,
  study: LibraryBig,
};

/** What it can be asked to do, in the menu's order. */
const MOVES = [
  "wave",
  "yes",
  "no",
  "happy",
  "thinking",
  "sad",
  "dance",
  "sleeping",
] as const satisfies readonly AvatarState[];

type SpaceBarProps = {
  space: SpaceId;
  time: Time;
  sound: boolean;
  building: boolean;
  onSpace: (id: SpaceId) => void;
  onTime: (time: Time) => void;
  onSound: (on: boolean) => void;
  onBuild: () => void;
  onMove: (move: AvatarState) => void;
};

/** Where it is, by day or by night, and what it can do. */
export function SpaceBar(props: SpaceBarProps) {
  const { space, time, sound, building, onSpace, onTime, onSound, onBuild, onMove } = props;
  const { t } = useTranslation("avatar");
  const SoundIcon = sound ? Volume2 : VolumeX;
  return (
    <div className={cn(BAR, "flex items-center p-1")}>
      <Popover>
        <PopoverTrigger asChild>
          <ToolbarButton label={t("space.pick")}>
            <TreePalm size={18} />
          </ToolbarButton>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="grid max-h-[70dvh] w-[17.5rem] grid-cols-2 gap-2 overflow-y-auto p-2.5"
        >
          {SPACE_IDS.map((id) => {
            const Icon = SPACE_ICONS[id];
            return (
              <button
                key={id}
                type="button"
                aria-pressed={space === id}
                onClick={() => onSpace(id)}
                className={cn(
                  TILE,
                  "overflow-hidden text-left",
                  space === id && "border-primary ring-1 ring-primary",
                )}
              >
                <img
                  src={spacePicture(id, time)}
                  alt=""
                  className="aspect-[16/10] w-full rounded-lg bg-muted object-cover"
                />
                <span className="flex items-center gap-1.5 px-1.5 py-1.5 text-[13px] font-medium">
                  <Icon size={14} className="shrink-0 text-muted-foreground" />
                  {t(`space.names.${id}`)}
                </span>
              </button>
            );
          })}
        </PopoverContent>
      </Popover>
      <ToolbarButton
        label={t("space.build")}
        aria-pressed={building}
        marked={building}
        onClick={onBuild}
      >
        <Hammer size={17} />
      </ToolbarButton>
      <ToolbarButton
        label={time === "day" ? t("space.toNight") : t("space.toDay")}
        onClick={() => onTime(time === "day" ? "night" : "day")}
      >
        {time === "day" ? <Moon size={17} /> : <Sun size={17} />}
      </ToolbarButton>
      <Popover>
        <PopoverTrigger asChild>
          <ToolbarButton label={t("moves.label")}>
            <PersonStanding size={18} />
          </ToolbarButton>
        </PopoverTrigger>
        <PopoverContent align="end" className="grid w-64 grid-cols-2 gap-0.5 p-2">
          {MOVES.map((move) => (
            <button
              key={move}
              type="button"
              onClick={() => onMove(move)}
              className={cn(TILE, "min-h-9 px-3 py-1.5 text-left text-sm")}
            >
              {t(`moves.${move}`)}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={sound}
            onClick={() => onSound(!sound)}
            className={cn(
              TILE,
              "col-span-2 mt-1 flex items-center gap-2 bg-muted px-3 py-2 text-sm",
            )}
          >
            <SoundIcon size={16} />
            {sound ? t("sound.on") : t("sound.off")}
          </button>
        </PopoverContent>
      </Popover>
    </div>
  );
}
