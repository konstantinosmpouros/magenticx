/**
 * The live 3D space, with what the character says in a little cloud over its
 * head. It fills its parent; AvatarSpace lays the bars on top.
 *
 * Written from scratch: no ready-made component (shadcn, AI Elements, Radix)
 * holds a 3D character. The engine (lib/engine) knows nothing of React: this
 * builds one Stage for the canvas and tells it what changed.
 */
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useReducedMotion } from "framer-motion";
import { useTheme } from "next-themes";
import { useTranslation } from "react-i18next";

import {
  CHARACTER_MODELS,
  CHARACTER_NAMES,
  CHARACTER_PICTURES,
} from "@/features/avatar/lib/assets";
import type { CharacterId } from "@/features/avatar/lib/engine/avatar";
import type { AvatarState } from "@/features/avatar/lib/engine/poses";
import type { Placed, SpaceId, Time } from "@/features/avatar/lib/engine/spaces";
import { Stage, type StageOptions } from "@/features/avatar/lib/engine/stage";
import type { Look } from "@/features/avatar/lib/engine/wardrobe";
import { readStageColors } from "@/features/avatar/lib/stageColors";
import type { Saying } from "@/features/avatar/lib/types";
import { orbFor, themeFor } from "@/styles/theme/themes";

/** Room kept between the cloud, or the tools, and the edges of the space (px). */
const EDGE = 12;
/** How far over the head the cloud hangs (px): its tail fills the gap. */
const CLOUD_LIFT = 40;

const between = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

type AvatarStageProps = {
  character: CharacterId;
  look: Look;
  state: AvatarState;
  /** Live loudness 0..1; null while there is no sound to follow, and it makes one up as it speaks. */
  level: RefObject<number | null>;
  saying: Saying | null;
  /** The heights of what lies over the bottom and the top of the space (px). */
  cover: number;
  top: number;
  space: SpaceId;
  time: Time;
  /** The user's own arrangement of a space, or null for the one it comes with. */
  layoutOf: (space: SpaceId) => Placed[] | null;
  /** The chosen thing's buttons; they follow it. */
  tools: ReactNode;
  onStage: (stage: Stage | null) => void;
  onLayout: NonNullable<StageOptions["onLayout"]>;
  onSelect: NonNullable<StageOptions["onSelect"]>;
};

export function AvatarStage({
  character,
  look,
  state,
  level,
  saying,
  cover,
  top,
  space,
  time,
  layoutOf,
  tools,
  onStage,
  onLayout,
  onSelect,
}: AvatarStageProps) {
  const { t } = useTranslation("avatar");
  const { resolvedTheme } = useTheme();
  const dark = themeFor(resolvedTheme).mode === "dark";
  const orb = orbFor(resolvedTheme);
  const calm = useReducedMotion() ?? false;
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cloudRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Stage | null>(null);
  const live = useRef({ onLayout, onSelect, top });
  live.current = { onLayout, onSelect, top };
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let stage: Stage;
    try {
      stage = new Stage(canvas, {
        models: CHARACTER_MODELS,
        calm,
        colors: readStageColors(dark),
        orb,
        onLayout: (id, layout) => live.current.onLayout(id, layout),
        onSelect: (item) => live.current.onSelect(item),
        onSky: (high, low) => {
          rootRef.current?.style.setProperty("--sky-top", high);
          rootRef.current?.style.setProperty("--sky-low", low);
        },
      });
    } catch {
      setFailed(true); // no WebGL here: a picture instead
      return;
    }
    // The graphics driver can take the context back at any time.
    const lost = () => setFailed(true);
    canvas.addEventListener("webglcontextlost", lost);
    stageRef.current = stage;
    stage.wear(character, look);
    stage.setTime(time);
    stage.enter(space, layoutOf(space));
    stage.cover = cover;
    stage.setState(state);
    onStage(stage);
    let gone = false;
    stage.character(character).then(
      () => !gone && setReady(true),
      () => !gone && setFailed(true),
    );

    // The cloud and the tools follow the stage every frame, outside React.
    let frame = 0;
    const at = { x: 0, y: 0 };
    const follow = () => {
      stage.setLevel(level.current);
      const cloud = cloudRef.current;
      if (cloud && stage.anchor(at)) {
        const { offsetWidth: w, offsetHeight: h } = cloud;
        const x = between(at.x - w / 2, EDGE, Math.max(EDGE, canvas.clientWidth - w - EDGE));
        const y = Math.max(live.current.top + 4, at.y - h - CLOUD_LIFT);
        cloud.style.transform = `translate(${x}px, ${y}px)`;
        cloud.style.setProperty("--tail", `${between(at.x - x, 26, w - 26)}px`);
      }
      const bench = toolsRef.current;
      if (bench && stage.chosenAt(at)) {
        const { offsetWidth: w, offsetHeight: h } = bench;
        const x = between(at.x - w / 2, 8, Math.max(8, canvas.clientWidth - w - 8));
        const low = canvas.clientHeight - stage.cover - h - 6;
        const y = Math.max(live.current.top + 4, Math.min(low, at.y + 16));
        bench.style.transform = `translate(${x}px, ${y}px)`;
      }
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      canvas.removeEventListener("webglcontextlost", lost);
      stage.dispose();
      stageRef.current = null;
      setReady(false);
      onStage(null);
    };
    // One stage per canvas; the effects below keep it up to date.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calm]);

  const entered = useRef(space);
  useEffect(() => {
    if (entered.current === space) return;
    entered.current = space;
    stageRef.current?.enter(space, layoutOf(space));
    // The layout is read when a space is entered; after that the stage is where it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [space]);
  useEffect(() => stageRef.current?.setTime(time), [time]);
  useEffect(() => {
    stageRef.current?.wear(character, look);
    stageRef.current?.character(character).catch(() => setFailed(true));
  }, [character, look]);
  useEffect(() => stageRef.current?.setState(state), [state]);
  useEffect(() => stageRef.current?.setOrb(orb), [orb]);
  useEffect(() => {
    if (stageRef.current) stageRef.current.cover = cover;
  }, [cover]);
  // A question ends in "?" or, in Greek, in ";": its hands say so.
  const asks = /[?;]\s*$/.test(saying?.text ?? "");
  useEffect(() => stageRef.current?.setTone(asks ? "ask" : "plain"), [asks]);
  useEffect(() => {
    // Two frames later next-themes has written data-theme on the page.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => stageRef.current?.recolor(readStageColors(dark)));
    });
    return () => cancelAnimationFrame(frame);
  }, [dark, resolvedTheme]);

  return (
    <div ref={rootRef} className="avatar-sky absolute inset-0 overflow-hidden">
      {failed ? (
        <div className="flex size-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
          <img
            src={CHARACTER_PICTURES[character]}
            alt={CHARACTER_NAMES[character]}
            className="size-40 rounded-full"
          />
          {t("stage.no3d")}
        </div>
      ) : (
        <canvas
          key={String(calm)}
          ref={canvasRef}
          data-ready={ready}
          className="absolute inset-0 size-full touch-none"
          role="img"
          aria-label={t("stage.label", { name: CHARACTER_NAMES[character] })}
        />
      )}
      {/* Said aloud and written in the chat: a third time would only repeat it to a screen reader. */}
      <div ref={cloudRef} className="avatar-cloud" aria-hidden="true">
        {saying && !failed ? (
          <p>
            {saying.text.slice(0, saying.shown)}
            <span className="invisible">{saying.text.slice(saying.shown)}</span>
          </p>
        ) : null}
      </div>
      <div ref={toolsRef} className="absolute left-0 top-0 w-max">
        {tools}
      </div>
    </div>
  );
}
