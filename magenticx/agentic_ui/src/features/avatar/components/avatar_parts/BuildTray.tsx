import { Check, Minus, Plus, RotateCcw, RotateCw, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ITEM_KINDS, type ItemKind } from "@/features/avatar/lib/engine/items";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { ToolbarButton } from "@/shared/ui/toolbar-button";

import { BAR, TILE } from "@/features/avatar/lib/barStyles";

type BuildTrayProps = {
  /** The thing the user is holding or last touched. */
  chosen: ItemKind | null;
  art: Record<string, string>;
  onAdd: (kind: ItemKind) => void;
  onReset: () => void;
  onDone: () => void;
};

/** The things that can stand in a space, while the user arranges it. */
export function BuildTray({ chosen, art, onAdd, onReset, onDone }: BuildTrayProps) {
  const { t } = useTranslation("avatar");
  return (
    <div
      className={cn(BAR, "flex animate-in flex-col gap-2 p-2.5 fade-in-0 slide-in-from-bottom-4")}
    >
      <div className="flex items-center gap-1 pl-1">
        <p className="mr-auto text-sm font-semibold">
          {chosen ? t(`items.${chosen}`) : t("build.hint")}
        </p>
        <ToolbarButton label={t("build.reset")} onClick={onReset}>
          <RotateCcw size={16} />
        </ToolbarButton>
        <Button size="sm" className="rounded-full" onClick={onDone}>
          <Check />
          {t("build.done")}
        </Button>
      </div>
      <div className="avatar-tray flex gap-1.5 overflow-x-auto pb-1">
        {ITEM_KINDS.map((kind) => (
          <button
            key={kind}
            type="button"
            aria-label={t("build.add", { item: t(`items.${kind}`) })}
            onClick={() => onAdd(kind)}
            className={cn(TILE, "flex w-[76px] shrink-0 flex-col items-center gap-0.5 px-1 py-1.5")}
          >
            {art[kind] ? (
              <img src={art[kind]} alt="" className="size-12 object-contain" />
            ) : (
              <span className="size-12" />
            )}
            <span className="w-full truncate text-center text-[11px] text-muted-foreground">
              {t(`items.${kind}`)}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

type ItemToolsProps = {
  item: ItemKind;
  onTurn: (radians: number) => void;
  onResize: (by: number) => void;
  onRemove: () => void;
};

/** One press of a turn button. */
const TURN = Math.PI / 6;
/** One press of a size button. */
const STEP = 1.15;

/** What can be done with the chosen thing; the stage keeps it beside the thing. */
export function ItemTools({ item, onTurn, onResize, onRemove }: ItemToolsProps) {
  const { t } = useTranslation("avatar");
  return (
    <div className={cn(BAR, "flex animate-in items-center p-1 fade-in-0 zoom-in-95")}>
      <ToolbarButton label={t("build.turnLeft")} onClick={() => onTurn(-TURN)}>
        <RotateCcw size={17} />
      </ToolbarButton>
      <ToolbarButton label={t("build.turnRight")} onClick={() => onTurn(TURN)}>
        <RotateCw size={17} />
      </ToolbarButton>
      <ToolbarButton label={t("build.smaller")} onClick={() => onResize(1 / STEP)}>
        <Minus size={17} />
      </ToolbarButton>
      <ToolbarButton label={t("build.bigger")} onClick={() => onResize(STEP)}>
        <Plus size={17} />
      </ToolbarButton>
      <ToolbarButton label={t("build.remove", { item: t(`items.${item}`) })} onClick={onRemove}>
        <Trash2 size={17} className="text-destructive" />
      </ToolbarButton>
    </div>
  );
}
