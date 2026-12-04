// The first visit, told as a short story (plan 49, Phase C). Built from
// scratch: no prebuilt onboarding component tells a story on our own sign-in
// sky, and the design (approved in the preview hub, tab #tour) is ours.
import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowRight, Check } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { LoginSky } from "@/features/auth/components/LoginSky";
import { usePetFlight } from "@/features/auth/hooks/usePetFlight";
import { useWelcomeTeam } from "@/features/auth/hooks/useWelcomeTeam";
import {
  DUST_MS,
  firstNameOf,
  INTERESTS,
  landAt,
  NEXT_SCENE,
  WELCOME_CHAPTERS,
} from "@/features/auth/lib/welcome";
import { useViewportWidth } from "@/shared/hooks/useViewportWidth";
import { saveWelcomeInterests } from "@/shared/lib/api";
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

/** Below this width the team is a column under the pet, not a constellation around it. */
const PHONE_WIDTH = 640;
/** Under reduced motion the dissolve is a plain fade this long. */
const REDUCED_DUST_MS = 400;
/** How long the pet cheers after a pick. */
const CHEER_MS = 900;

/**
 * The welcome story. It starts where the sign-in page left off: the card has
 * begun turning to stardust (Login drives that with its own state and hands
 * the card's box to the welcome store); then a falling star lands and becomes
 * the pet, which says hello, asks what brought them here, lets them pick the
 * light (the real theme, live) and introduces the team as a constellation.
 * Then the chat opens under the sky, the sky dissolves and the pet flies to
 * its seat above the composer (usePetFlight); the tour takes over from there.
 * No panels: words and choices sit straight on the sky.
 *
 * Mounted by app/WelcomeOverlay above the routes, so it survives the move
 * from `/login` into the chat. On a replay (Help menu) it starts at hello,
 * over the app. Skip intro, Esc and "Take me in" all end it the same way.
 * Under reduced motion there are no stars and no dust: plain fades.
 */
export default function WelcomeStory() {
  const navigate = useNavigate();
  const reduce = Boolean(useReducedMotion());
  const vw = useViewportWidth();
  const phone = vw < PHONE_WIDTH;
  const dustFrom = useWelcomeStore((s) => s.dustFrom);
  const picked = useWelcomeStore((s) => s.interests);
  const toggleInterest = useWelcomeStore((s) => s.toggleInterest);
  const fly = useWelcomeStore((s) => s.fly);
  const land = useWelcomeStore((s) => s.land);
  const profile = useWorkspaceStore((s) => s.userProfile);
  const [firstName] = useState(() => firstNameOf(profile ?? loadSession()?.user));
  // From the sign-in page the card is still dissolving; a replay starts at hello.
  const [scene, setScene] = useState<WelcomeScene>(() => (dustFrom ? "signing" : "hello"));
  const [openStar, setOpenStar] = useState<string | null>(null);
  const [cheer, setCheer] = useState(false);
  const { team, line: teamLine } = useWelcomeTeam(picked);
  const petRef = useRef<HTMLDivElement>(null);
  const flyRef = useRef<HTMLDivElement>(null);
  const petSize = phone ? 104 : 136;
  const leaving = scene === "enter";

  // The card turns to stars, then the story begins.
  useEffect(() => {
    if (scene !== "signing") return;
    const t = window.setTimeout(() => setScene("hello"), reduce ? REDUCED_DUST_MS : DUST_MS);
    return () => window.clearTimeout(t);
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
  const toggleStar = (id: string) => setOpenStar((o) => (o === id ? null : id));

  const petState: CompanionState = cheer
    ? "happy"
    : scene === "interests"
      ? "listening"
      : scene === "theme"
        ? "idle"
        : "speaking";

  if (scene === "done") return null;
  const chapter = WELCOME_CHAPTERS.indexOf(scene);
  // On a wide screen the team gathers around the pet: the title moves above it and the pet glides down.
  const hub = !phone && (scene === "team" || leaving);
  // "Take me in" arrives once the last star (your own) has landed.
  const lastStarLands = landAt(team.length - 1);
  const teamTitle = (
    <>
      <h1 className="text-3xl font-semibold tracking-[-0.03em] text-white sm:text-5xl">
        <Words text="Your team is ready." />
      </h1>
      <p className="mt-3 max-w-lg text-balance text-base text-white/70">
        <Words text={teamLine} delay={0.3} />
      </p>
    </>
  );

  return (
    <div className="fixed inset-0 z-[130]" role="dialog" aria-modal="true" aria-label="Welcome to mAgenticX">
      <motion.div
        className="absolute inset-0 isolate overflow-y-auto"
        initial={{ opacity: 0 }}
        animate={{ opacity: leaving && flying ? 0 : 1 }}
        transition={{ duration: leaving ? 0.9 : 0.6, ease: "easeInOut" }}
      >
        {/* The sign-in page's own sky shows through while the card turns to
            stars; this copy fades in over it once the dust has gone (and over
            the app, on a replay), ready for the shooting star. */}
        {scene !== "signing" || reduce ? (
          <motion.div
            className="absolute inset-0 -z-10"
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
            Skip intro
          </button>
        ) : null}

        <div className="flex min-h-full flex-col items-center justify-center px-4 py-16 text-center">
          {scene === "signing" ? (
            dustFrom && !reduce ? (
              <Stardust rect={dustFrom} />
            ) : null
          ) : (
            <>
              {hub ? (
                <motion.div
                  className="flex flex-col items-center"
                  animate={leaving ? { opacity: 0, y: -10, filter: "blur(6px)" } : { opacity: 1 }}
                  transition={{ duration: 0.3 }}
                >
                  {teamTitle}
                </motion.div>
              ) : null}

              <motion.div
                layout={!reduce}
                ref={petRef}
                transition={{ layout: { duration: 0.6, ease: [0.4, 0, 0.2, 1] } }}
                className={cn("relative transition-opacity", hub && "mb-[215px] mt-[115px]", flying && "opacity-0")}
              >
                <Arrival size={petSize} state={petState} />
                {hub ? (
                  <motion.div animate={{ opacity: leaving ? 0 : 1 }} transition={{ duration: 0.3 }}>
                    <TeamHub team={team} open={openStar} onToggle={toggleStar} viewportWidth={vw} />
                  </motion.div>
                ) : null}
              </motion.div>

              <AnimatePresence mode="wait">
                <motion.div
                  key={leaving ? "team" : scene}
                  className="mt-6 flex w-full max-w-3xl flex-col items-center"
                  animate={leaving ? { opacity: 0, y: -10, filter: "blur(6px)" } : { opacity: 1 }}
                  transition={{ duration: 0.3 }}
                  exit={{ opacity: 0, y: -14, filter: "blur(6px)", transition: { duration: 0.25 } }}
                >
                  {scene === "hello" ? (
                    <>
                      <h1 className="text-4xl font-semibold tracking-[-0.03em] text-white sm:text-6xl">
                        <Words text={firstName ? `Hi, ${firstName}.` : "Hi there."} delay={1.1} />
                      </h1>
                      <p className="mt-4 max-w-md text-balance text-base leading-relaxed text-white/70 sm:text-lg">
                        <Words
                          text="I'm your companion. I live here with your agents, and I'd love to show you around."
                          delay={1.5}
                        />
                      </p>
                      <Later delay={2.6} className="mt-10">
                        <Button onClick={next} className="h-11 gap-2 rounded-full px-6">
                          Nice to meet you <ArrowRight className="size-4" />
                        </Button>
                      </Later>
                    </>
                  ) : null}

                  {scene === "interests" ? (
                    <>
                      <h1 className="text-3xl font-semibold tracking-[-0.03em] text-white sm:text-5xl">
                        <Words text="What brings you here?" />
                      </h1>
                      <p className="mt-3 max-w-md text-balance text-base text-white/70">
                        <Words text="Pick a few. I'll line up the right agents for you." delay={0.35} />
                      </p>
                      <Later delay={0.8} className="mt-8 grid w-full max-w-2xl grid-cols-2 gap-2.5 sm:grid-cols-3">
                        {INTERESTS.map(({ id, icon: Icon, label }) => {
                          const on = picked.includes(id);
                          return (
                            <button
                              key={id}
                              type="button"
                              aria-pressed={on}
                              onClick={() => {
                                toggleInterest(id);
                                react();
                              }}
                              className={cn(
                                "flex items-center gap-2.5 rounded-2xl border px-3.5 py-3 text-left text-sm font-medium backdrop-blur-sm transition-[background-color,border-color,transform] duration-150 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 motion-reduce:active:scale-100",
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
                              {label}
                            </button>
                          );
                        })}
                      </Later>
                      <Later delay={1.1} className="mt-10">
                        <Button onClick={next} className="h-11 gap-2 rounded-full px-6">
                          {picked.length ? "Continue" : "Skip for now"} <ArrowRight className="size-4" />
                        </Button>
                      </Later>
                    </>
                  ) : null}

                  {scene === "theme" ? (
                    <>
                      <h1 className="text-3xl font-semibold tracking-[-0.03em] text-white sm:text-5xl">
                        <Words text="Choose your light." />
                      </h1>
                      <p className="mt-3 max-w-md text-balance text-base text-white/70">
                        <Words text="The whole workspace follows it, and so do I." delay={0.3} />
                      </p>
                      <Later delay={0.7} className="mt-8">
                        <ThemeChoice onPicked={react} />
                      </Later>
                      <Later delay={1} className="mt-10">
                        <Button onClick={next} className="h-11 gap-2 rounded-full px-6">
                          Looks good <ArrowRight className="size-4" />
                        </Button>
                      </Later>
                    </>
                  ) : null}

                  {scene === "team" || leaving ? (
                    <>
                      {phone ? (
                        <>
                          {teamTitle}
                          <div className="mt-8 w-full">
                            <TeamList team={team} open={openStar} onToggle={toggleStar} />
                          </div>
                        </>
                      ) : null}
                      <Later delay={reduce ? 0.3 : lastStarLands + 0.3} className="mt-8 flex flex-col items-center gap-5">
                        <p className="text-sm text-white/55">Tap a star to see what it can do.</p>
                        <Button onClick={next} disabled={leaving} className="h-11 gap-2 rounded-full px-6">
                          Take me in <ArrowRight className="size-4" />
                        </Button>
                      </Later>
                    </>
                  ) : null}
                </motion.div>
              </AnimatePresence>
            </>
          )}
        </div>

        {chapter >= 0 ? (
          <div
            className="pointer-events-none absolute inset-x-0 bottom-6 flex justify-center gap-1.5"
            role="img"
            aria-label={`Part ${chapter + 1} of ${WELCOME_CHAPTERS.length}`}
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
      </motion.div>

      {/* The pet leaving the sky for its seat in the new chat; moved frame by frame by usePetFlight. */}
      {leaving && flyFrom ? (
        <div
          ref={flyRef}
          className={cn("pointer-events-none fixed origin-center", !flying && "invisible")}
          style={{ left: flyFrom.left, top: flyFrom.top, width: flyFrom.width, height: flyFrom.height }}
        >
          <Companion state="happy" size={flyFrom.width} glow={false} label="Your companion" />
        </div>
      ) : null}
    </div>
  );
}
