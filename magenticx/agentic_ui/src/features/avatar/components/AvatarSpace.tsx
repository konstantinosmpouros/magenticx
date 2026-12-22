/**
 * A character in its own space, with everything the user can do there: who it
 * is and what it wears at the top left, where it is and what it can do at the
 * top right, and the things to arrange the space with at the bottom.
 *
 * It knows nothing of voice mode or of the chat: it is told a state ("it
 * listens", "it speaks"), how loud, and which words. A default export, so the
 * page can load it, and three.js with it, only when it is wanted.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useTheme } from "next-themes";

import { AvatarStage } from "@/features/avatar/components/AvatarStage";
import { BuildTray, ItemTools } from "@/features/avatar/components/avatar_parts/BuildTray";
import { CharacterBar } from "@/features/avatar/components/avatar_parts/CharacterBar";
import { SpaceBar } from "@/features/avatar/components/avatar_parts/SpaceBar";
import { useAvatarSettings } from "@/features/avatar/hooks/useAvatarSettings";
import { useStageArt } from "@/features/avatar/hooks/useStageArt";
import type { ItemKind } from "@/features/avatar/lib/engine/items";
import type { AvatarState } from "@/features/avatar/lib/engine/poses";
import type { Time } from "@/features/avatar/lib/engine/spaces";
import type { Stage } from "@/features/avatar/lib/engine/stage";
import type { Saying } from "@/features/avatar/lib/types";
import { themeFor } from "@/styles/theme/themes";

type AvatarSpaceProps = {
  state: AvatarState;
  /** Live loudness 0..1, read every frame; null while there is none to follow. */
  level: RefObject<number | null>;
  saying: Saying | null;
  /** What the user last said, shown while it answers. */
  heard: string | null;
  /** Pixels the page's own bar takes at the bottom. */
  under: number;
};

export default function AvatarSpace({ state, level, saying, heard, under }: AvatarSpaceProps) {
  const { resolvedTheme } = useTheme();
  const { settings, look, change, wear, arrange } = useAvatarSettings();
  const { character, space, sound, layouts } = settings;

  // Night in a dark theme, day in a light one, until the user says otherwise.
  const themeTime: Time = themeFor(resolvedTheme).mode === "dark" ? "night" : "day";
  const [time, setTime] = useState<Time>(themeTime);
  useEffect(() => setTime(themeTime), [themeTime]);

  const [building, setBuilding] = useState(false);
  const [chosen, setChosen] = useState<ItemKind | null>(null);
  const [wantArt, setWantArt] = useState(false);
  const art = useStageArt(wantArt);

  const stage = useRef<Stage | null>(null);
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const onStage = useCallback((next: Stage | null) => {
    stage.current = next;
    if (next) next.sounds.on = soundRef.current;
  }, []);
  useEffect(() => {
    if (stage.current) stage.current.sounds.on = sound;
  }, [sound]);
  const onSelect = useCallback(
    (item: { kind: ItemKind } | null) => setChosen(item?.kind ?? null),
    [],
  );
  const build = (on: boolean) => {
    if (on) setWantArt(true);
    setBuilding(on);
    stage.current?.edit(on);
  };

  // What the bars cover: the cloud stays under the upper one, the scene is centred over the lower.
  const headRef = useRef<HTMLElement>(null);
  const footRef = useRef<HTMLElement>(null);
  const [bars, setBars] = useState({ top: 64, bottom: 0 });
  useEffect(() => {
    const read = () =>
      setBars({
        top: headRef.current?.offsetHeight ?? 64,
        bottom: footRef.current?.offsetHeight ?? 0,
      });
    const watch = new ResizeObserver(read);
    if (headRef.current) watch.observe(headRef.current);
    if (footRef.current) watch.observe(footRef.current);
    return () => watch.disconnect();
  }, []);

  const answering = state === "thinking" || state === "speaking";
  return (
    <div className="avatar-space absolute inset-0 overflow-hidden">
      <AvatarStage
        character={character}
        look={look}
        // While the user arranges the space it stands by instead of coming to the front.
        state={building ? "idle" : state}
        level={level}
        saying={saying}
        cover={under + bars.bottom}
        top={bars.top}
        space={space}
        time={time}
        layoutOf={(id) => layouts[id] ?? null}
        onStage={onStage}
        onSelect={onSelect}
        onLayout={arrange}
        tools={
          building && chosen ? (
            <ItemTools
              item={chosen}
              onTurn={(by) => stage.current?.turnSelected(by)}
              onResize={(by) => stage.current?.sizeSelected(by)}
              onRemove={() => stage.current?.removeSelected()}
            />
          ) : null
        }
      />
      <header
        ref={headRef}
        className="avatar-head pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-1.5"
      >
        <CharacterBar
          character={character}
          look={look}
          art={art}
          onNeedArt={() => setWantArt(true)}
          onPick={(id) => change({ character: id })}
          onWear={wear}
        />
        <SpaceBar
          space={space}
          time={time}
          sound={sound}
          building={building}
          onSpace={(id) => change({ space: id })}
          onTime={setTime}
          onSound={(on) => change({ sound: on })}
          onBuild={() => build(!building)}
          onMove={(move) => stage.current?.emote(move)}
        />
      </header>
      <footer
        ref={footRef}
        style={{ bottom: under }}
        className="pointer-events-none absolute inset-x-0 mx-auto w-full max-w-3xl px-3"
      >
        {building ? (
          <BuildTray
            chosen={chosen}
            art={art}
            onAdd={(kind) => stage.current?.add(kind)}
            onReset={() => stage.current?.resetSpace()}
            onDone={() => build(false)}
          />
        ) : heard && answering ? (
          <p className="ml-auto w-fit max-w-[85%] truncate rounded-2xl bg-chat-user px-3.5 py-1.5 text-sm text-chat-user-foreground">
            {heard}
          </p>
        ) : null}
      </footer>
    </div>
  );
}
