// The first visit, told as a short story (plan 49, Phase C). Built from
// scratch: no prebuilt onboarding component tells a story on our own sign-in
// sky, and the design (approved in the preview hub, tab #tour) is ours.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowRight, Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { LoginSky } from "@/features/auth/components/LoginSky";
import { usePetFlight } from "@/features/auth/hooks/usePetFlight";
import { useWelcomeTeam } from "@/features/auth/hooks/useWelcomeTeam";
import {
  CONSTELLATION_DRAWN_S,
  DUST_MS,
  firstNameOf,
  INTERESTS,
  NEXT_SCENE,
  WELCOME_CHAPTERS,
} from "@/features/auth/lib/welcome";
import { hubLayout, storyStage } from "@/features/auth/lib/welcomeHub";
import { useViewportHeight } from "@/shared/hooks/useViewportHeight";
import { useViewportWidth } from "@/shared/hooks/useViewportWidth";
import { saveWelcomeInterests } from "@/shared/lib/api";
import { PET_NAME, PRODUCT_NAME } from "@/shared/lib/consts";
import { loadSession } from "@/shared/lib/authStorage";
import type { CompanionState, WelcomeScene } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { useWelcomeStore } from "@/shared/stores/welcomeStore";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { Button } from "@/shared/ui/button";
import { Companion } from "@/shared/ui/companion";

import { Arrival } from "./Arrival";
import { Stardust } from "./Stardust";
import { TeamHub } from "./TeamHub";
import { TeamList } from "./TeamList";
import { ThemeChoice } from "./ThemeChoice";
import { Later, Words } from "./Words";

/** Below this width the pet is smaller. */
const PHONE_WIDTH = 640;
/** Under reduced motion the dissolve is a plain fade this long. */
const REDUCED_DUST_MS = 400;
/** How long the pet cheers after a pick. */
const CHEER_MS = 900;
/** A chapter's words and choices crossfade in this long; they leave in about 65% of it. */
const ENTER_S = 0.35;
const EXIT_S = 0.23;
/** The light stagger between chips (and cards) as they come in. */
const STAGGER_S = 0.05;
/** The gap between the pinned pet and the words above it or the choices below it. */
const PET_GAP = 28;

/**
 * The welcome story. It starts where the sign-in page left off: the card has
 * begun turning to stardust (Login drives that with its own state and hands
 * the card's box to the welcome store); then a falling star lands and becomes
 * the pet, which says hello, asks what brought them here, lets them pick the
 * light (the real theme, live) and shows the team as a constellation of
 * stars around it (Omni, your agents & knowledge, automations, plugins, voice).
 * Then the chat opens under the sky, the sky dissolves and the pet flies to
 * its seat above the composer (usePetFlight); the tour takes over from there.
 * No panels: words and choices sit straight on the sky. The pet is mounted
 * once and pinned at one spot for every chapter (storyStage); each chapter's
 * words and choices crossfade in and out around it, so nothing jumps.
 *
 * Mounted by app/WelcomeOverlay above the routes, so it survives the move
 * from `/login` into the chat. Without the card's box (reduced motion) it
 * starts at hello. Skip intro, Esc and "Take me in" all end it the same way.
 * Under reduced motion there are no stars and no dust: plain fades.
 */
export default function WelcomeStory() {
  const { t } = useTranslation("auth");
  const navigate = useNavigate();
  const reduce = Boolean(useReducedMotion());
  const vw = useViewportWidth();
  const vh = useViewportHeight();
  const phone = vw < PHONE_WIDTH;
  const dustFrom = useWelcomeStore((s) => s.dustFrom);
  const picked = useWelcomeStore((s) => s.interests);
  const toggleInterest = useWelcomeStore((s) => s.toggleInterest);
  const fly = useWelcomeStore((s) => s.fly);
  const land = useWelcomeStore((s) => s.land);
  const profile = useWorkspaceStore((s) => s.userProfile);
  const [firstName] = useState(() => firstNameOf(profile ?? loadSession()?.user));
  // The card is still dissolving; with no card's box to dissolve, the story starts at hello.
  const [scene, setScene] = useState<WelcomeScene>(() => (dustFrom ? "signing" : "hello"));
  const [openStar, setOpenStar] = useState<string | null>(null);
  const [cheer, setCheer] = useState(false);
  const areas = useWelcomeTeam(picked);
  const petRef = useRef<HTMLDivElement>(null);
  const flyRef = useRef<HTMLDivElement>(null);
  const petSize = phone ? 104 : 136;
  const leaving = scene === "enter";

  // The card turns to stars, then the story begins.
  useEffect(() => {
    if (scene !== "signing") return;
    const timer = window.setTimeout(() => setScene("hello"), reduce ? REDUCED_DUST_MS : DUST_MS);
    return () => window.clearTimeout(timer);
  }, [scene, reduce]);

  // Into the app: the chat opens under the sky (client-side, so this page and
  // its pet stay), and the pet flies to its seat once the chat is there.
  useEffect(() => {
    if (!leaving) return;
    fly();
    navigate("/", { replace: true });
  }, [leaving, fly, navigate]);

  const onLanded = useCallback(() => {
    setScene("done");
    land();
  }, [land]);
  const { from: flyFrom, flying } = usePetFlight({
    petRef,
    flyRef,
    active: leaving,
    reduceMotion: reduce,
    onLanded,
  });

  // The answer to "What brings you here?" is kept on the account once the
  // story moves past that chapter (Next, Enter, Skip intro or Esc). Leaving it
  // with nothing picked is an answer too. A failed save never holds the story
  // up: the welcome goes on and the answer is simply not kept.
  const answeredRef = useRef(false);
  useEffect(() => {
    if (scene === "interests") {
      answeredRef.current = true;
      return;
    }
    if (!answeredRef.current) return;
    answeredRef.current = false;
    const userId = profile?.id ?? loadSession()?.user?.id;
    if (!userId) return;
    saveWelcomeInterests(userId, useWelcomeStore.getState().interests).catch((error: unknown) => {
      if (import.meta.env.DEV) console.warn("welcome interests not saved", error);
    });
  }, [scene, profile?.id]);

  const next = useCallback(() => {
    const to = NEXT_SCENE[scene];
    if (to) setScene(to);
  }, [scene]);

  useEffect(() => {
    if (!WELCOME_CHAPTERS.includes(scene)) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) next();
      if (e.key === "Escape") setScene("enter");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [scene, next]);

  const cheerTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(cheerTimer.current), []);
  const react = () => {
    setCheer(true);
    window.clearTimeout(cheerTimer.current);
    cheerTimer.current = window.setTimeout(() => setCheer(false), CHEER_MS);
  };
  // Once something has been tapped the hint no longer waits for the stars to fall.
  const [tapped, setTapped] = useState(false);
  const toggleStar = (id: string) => {
    setTapped(true);
    setOpenStar((o) => (o === id ? null : id));
  };

  const petState: CompanionState = cheer
    ? "happy"
    : scene === "interests"
      ? "listening"
      : scene === "theme"
        ? "idle"
        : "speaking";

  if (scene === "done") return null;
  const chapter = WELCOME_CHAPTERS.indexOf(scene);
  // The pet is pinned at one spot for the whole story (storyStage): from 640px
  // wide the constellation's centre, on a phone the top centre. Each chapter's
  // words sit above it and its choices below it, crossfading in and out, so
  // the pet never moves; the last chapter's stars gather around the same spot.
  const layout = hubLayout(vw, petSize, areas);
  const stage = storyStage(vw, vh, petSize, layout);
  const petTop = stage.petY - petSize / 2;
  const petBottom = stage.petY + petSize / 2;
  // The chapter whose words are on screen: none while the card dissolves or the pet flies in.
  const shown = scene === "signing" || leaving ? null : scene;
  // The hint and "Take me in" arrive once the last star has landed and its line is in.
  const allLit = CONSTELLATION_DRAWN_S;
  const slot = {
    initial: reduce ? { opacity: 0 } : { opacity: 0, y: 8 },
    animate: { opacity: 1, y: 0, transition: { duration: ENTER_S, ease: "easeOut" as const } },
    exit: reduce
      ? { opacity: 0, transition: { duration: EXIT_S } }
      : { opacity: 0, y: -6, transition: { duration: EXIT_S, ease: "easeIn" as const } },
  };
  const teamTitle = (
    <>
      <h1 className="text-3xl font-bold tracking-[-0.03em] text-white sm:text-[46px] sm:leading-[1.1]">
        <Words text={t("welcome.teamTitle")} />
      </h1>
      <p className="mt-2 max-w-2xl text-balance text-[15px] text-white/70">
        <Words
          text={t("welcome.teamBody")}
          delay={0.3}
        />
      </p>
    </>
  );
  const hint = <p className="text-[13px] text-white/60">{t("welcome.teamHint")}</p>;
  const takeMeIn = (
    <Later delay={reduce ? 0.3 : allLit + 0.2}>
      <Button onClick={next} disabled={leaving} className="h-11 gap-2 rounded-full px-6">
        {t("welcome.enter")} <ArrowRight className="size-4" />
      </Button>
    </Later>
  );

  // Each chapter's words (above the pet) and choices (below it). On a phone both run below it.
  const above: Partial<Record<WelcomeScene, ReactNode>> = {
    hello: (
      <h1 className="text-4xl font-semibold tracking-[-0.03em] text-white sm:text-6xl">
        <Words text={firstName ? t("welcome.helloName", { name: firstName }) : t("welcome.hello")} delay={1.1} />
      </h1>
    ),
    interests: (
      <>
        <h1 className="text-3xl font-semibold tracking-[-0.03em] text-white sm:text-5xl">
          <Words text={t("welcome.interestsTitle")} />
        </h1>
        <p className="mt-3 max-w-md text-balance text-base text-white/70">
          <Words text={t("welcome.interestsBody")} delay={0.35} />
        </p>
      </>
    ),
    theme: (
      <>
        <h1 className="text-3xl font-semibold tracking-[-0.03em] text-white sm:text-5xl">
          <Words text={t("welcome.themeTitle")} />
        </h1>
        <p className="mt-3 max-w-md text-balance text-base text-white/70">
          <Words text={t("welcome.themeBody")} delay={0.3} />
        </p>
      </>
    ),
  };
  const below: Partial<Record<WelcomeScene, ReactNode>> = {
    hello: (
      <>
        <p className="max-w-md text-balance text-base leading-relaxed text-white/70 sm:text-lg">
          <Words
            text={t("welcome.helloBody", { pet: PET_NAME })}
            delay={1.5}
          />
        </p>
        <Later delay={2.6} className="mt-8">
          <Button onClick={next} className="h-11 gap-2 rounded-full px-6">
            {t("welcome.helloNext")} <ArrowRight className="size-4" />
          </Button>
        </Later>
      </>
    ),
    interests: (
      <>
        <div className="grid w-full max-w-2xl grid-cols-2 gap-2.5 sm:grid-cols-3">
          {INTERESTS.map(({ id, icon: Icon, label }, i) => {
            const on = picked.includes(id);
            return (
              <motion.div
                key={id}
                className="flex"
                initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: reduce ? 0 : 0.6 + i * STAGGER_S, duration: ENTER_S, ease: "easeOut" }}
              >
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    toggleInterest(id);
                    react();
                  }}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-2xl border px-3.5 py-3 text-left text-sm font-medium backdrop-blur-sm transition-[background-color,border-color,transform] duration-150 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 motion-reduce:active:scale-100",
                    on
                      ? "border-[hsl(var(--primary-glow)/0.8)] bg-[hsl(var(--primary)/0.28)] text-white"
                      : "border-white/15 bg-white/[0.06] text-white/80 hover:bg-white/10",
                  )}
                >
                  <span
                    className={cn(
                      "grid size-8 shrink-0 place-items-center rounded-xl",
                      on ? "bg-white/20" : "bg-white/[0.07]",
                    )}
                  >
                    {on ? (
                      <Check className="size-4" aria-hidden="true" />
                    ) : (
                      <Icon className="size-4" aria-hidden="true" />
                    )}
                  </span>
                  {t(label)}
                </button>
              </motion.div>
            );
          })}
        </div>
        <Later delay={1.1} className="mt-8">
          <Button onClick={next} className="h-11 gap-2 rounded-full px-6">
            {picked.length ? t("welcome.continue") : t("welcome.skipForNow")} <ArrowRight className="size-4" />
          </Button>
        </Later>
      </>
    ),
    theme: (
      <>
        <ThemeChoice onPicked={react} delay={0.6} />
        <Later delay={1} className="mt-8">
          <Button onClick={next} className="h-11 gap-2 rounded-full px-6">
            {t("welcome.themeNext")} <ArrowRight className="size-4" />
          </Button>
        </Later>
      </>
    ),
  };

  return (
    <div
      className="fixed inset-0 z-[130]"
      role="dialog"
      aria-modal="true"
      aria-label={t("welcome.dialog", { product: PRODUCT_NAME })}
    >
      <motion.div
        className="absolute inset-0 isolate overflow-y-auto"
        initial={{ opacity: 0 }}
        animate={{ opacity: leaving && flying ? 0 : 1 }}
        transition={{ duration: leaving ? 0.9 : 0.6, ease: "easeInOut" }}
      >
        {/* The sign-in page's own sky shows through while the card turns to
            stars; this copy fades in over it once the dust has gone, ready for the shooting star. */}
        {scene !== "signing" || reduce ? (
          <motion.div
            // Fixed, not absolute: a long chapter scrolls, and the sky has to stay behind all of it.
            className="fixed inset-0 -z-10"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: reduce ? 0.3 : 0.9, ease: "easeInOut" }}
          >
            <LoginSky />
          </motion.div>
        ) : null}

        {chapter >= 0 ? (
          <button
            type="button"
            onClick={() => setScene("enter")}
            className="absolute right-4 top-4 z-10 rounded-full px-3 py-1.5 text-sm text-white/60 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >
            {t("welcome.skip")}
          </button>
        ) : null}

        {scene === "signing" && dustFrom && !reduce ? <Stardust rect={dustFrom} /> : null}

        {/* The stage: as tall as the window at least (or what the constellation
            needs). The pet is pinned in it; the chapters come and go around it. */}
        <div
          className={cn("relative px-4 text-center", phone && "flex min-h-full flex-col")}
          style={phone ? undefined : { minHeight: stage.height }}
        >
          {/* The pet, mounted once for the whole story: only its state changes. */}
          {scene !== "signing" ? (
            <div
              ref={petRef}
              data-welcome-pet=""
              className={cn("absolute left-1/2 z-[1] transition-opacity", flying && "opacity-0")}
              style={{ top: petTop, width: petSize, height: petSize, marginLeft: -petSize / 2 }}
            >
              <Arrival size={petSize} state={petState} />
            </div>
          ) : null}

          {phone ? (
            <>
              {/* Room for the pet at the top; the chapter runs under it. */}
              <div aria-hidden className="shrink-0" style={{ height: petBottom + PET_GAP }} />
              <div className="grid justify-items-center">
                <AnimatePresence>
                  {shown ? (
                    <motion.div key={shown} {...slot} className="flex w-full flex-col items-center [grid-area:1/1]">
                      {shown === "team" ? (
                        <>
                          {teamTitle}
                          <div className="mt-8 w-full">
                            <TeamList areas={areas} open={openStar} onToggle={toggleStar} />
                          </div>
                          <Later delay={reduce || tapped ? 0 : allLit} className="mt-6">
                            {hint}
                          </Later>
                          <div className="mt-4">{takeMeIn}</div>
                        </>
                      ) : (
                        <>
                          {above[shown]}
                          <div className="mt-8 flex w-full flex-col items-center">{below[shown]}</div>
                        </>
                      )}
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>
            </>
          ) : (
            <>
              {/* Above the pet: each chapter's words, their foot a gap over its head. */}
              <div className="absolute inset-x-4 top-0 grid" style={{ height: petTop - PET_GAP }}>
                <AnimatePresence>
                  {shown && shown !== "team" ? (
                    <motion.div
                      key={shown}
                      {...slot}
                      className="flex flex-col items-center justify-end self-end [grid-area:1/1]"
                    >
                      {above[shown]}
                    </motion.div>
                  ) : null}
                  {shown === "team" ? (
                    // The last chapter's title, over the constellation (storyStage places it).
                    <motion.div
                      key="team"
                      {...slot}
                      className="flex flex-col items-center self-start [grid-area:1/1]"
                      style={{ paddingTop: stage.titleTop }}
                    >
                      {teamTitle}
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>

              {/* Below the pet: each chapter's choices, a gap under its feet. */}
              <div className="absolute inset-x-4 grid justify-items-center" style={{ top: petBottom + PET_GAP }}>
                <AnimatePresence>
                  {shown && shown !== "team" ? (
                    <motion.div key={shown} {...slot} className="flex w-full flex-col items-center [grid-area:1/1]">
                      {below[shown]}
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>

              {/* The constellation around the pet. */}
              <AnimatePresence>
                {shown === "team" ? (
                  <motion.div
                    key="hub"
                    className="absolute left-1/2"
                    style={{ top: stage.petY }}
                    initial={{ opacity: 1 }}
                    exit={slot.exit}
                  >
                    <TeamHub
                      areas={areas}
                      layout={layout}
                      petSize={petSize}
                      open={openStar}
                      onToggle={toggleStar}
                    />
                  </motion.div>
                ) : null}
              </AnimatePresence>

              {/* The last chapter's foot: the hint over "Take me in", above the dots. */}
              <AnimatePresence>
                {shown === "team" ? (
                  <motion.div
                    key="foot"
                    {...slot}
                    className="absolute inset-x-4 flex flex-col items-center"
                    style={{ top: stage.footTop }}
                  >
                    <Later delay={reduce || tapped ? 0 : allLit}>{hint}</Later>
                    <div className="mt-3.5">{takeMeIn}</div>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </>
          )}

          {chapter >= 0 ? (
            <div
              className={cn(
                "pointer-events-none flex justify-center gap-1.5",
                phone ? "mt-auto pb-5 pt-8" : "absolute inset-x-0 bottom-5",
              )}
              role="img"
              aria-label={t("welcome.progress", { current: chapter + 1, total: WELCOME_CHAPTERS.length })}
            >
              {WELCOME_CHAPTERS.map((c, i) => (
                <motion.span
                  key={c}
                  className={cn(
                    "h-1.5 rounded-full",
                    i === chapter ? "bg-white" : i < chapter ? "bg-white/50" : "bg-white/20",
                  )}
                  initial={false}
                  animate={{ width: i === chapter ? 20 : 6 }}
                />
              ))}
            </div>
          ) : null}
        </div>
      </motion.div>

      {/* The pet leaving the sky for its seat in the new chat; moved frame by frame by usePetFlight. */}
      {leaving && flyFrom ? (
        <div
          ref={flyRef}
          className={cn("pointer-events-none fixed origin-center", !flying && "invisible")}
          style={{
            left: flyFrom.left,
            top: flyFrom.top,
            width: flyFrom.width,
            height: flyFrom.height,
          }}
        >
          <Companion state="happy" size={flyFrom.width} glow={false} label={t("welcome.companion", { pet: PET_NAME })} />
        </div>
      ) : null}
    </div>
  );
}
