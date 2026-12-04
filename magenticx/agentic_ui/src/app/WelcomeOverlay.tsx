import { lazy, Suspense, useEffect } from "react";

import { loadWelcomeStory } from "@/app/routeLoaders";
import { useWelcomeStore } from "@/shared/stores/welcomeStore";

const WelcomeStory = lazy(loadWelcomeStory);

/**
 * Where the first-visit story (plan 49) is drawn: above the routes, beside
 * `<Routes>` in App.tsx, not inside a page.
 *
 * Why here: the story starts on the sign-in page (`/login?welcome=1`) and ends
 * by opening the chat with a client-side navigation, so the pet can fly from
 * the sky onto the chat's greeting pet. `/login` and the workspace are sibling
 * routes — the sign-in page unmounts the moment the chat mounts — so an
 * overlay owned by either would vanish mid-flight. Mounted here it lives
 * through the route change, inside the router and the ThemeProvider (the
 * theme chapter sets the real theme). It renders nothing until the welcome
 * store says the story is on ("story", then "flying" while the pet flies); the
 * tour that follows is the workspace shell's (features/onboarding).
 */
export function WelcomeOverlay() {
  const phase = useWelcomeStore((s) => s.phase);

  // A brand-new account lands on the sign-in page with `?welcome=1`: fetch the
  // story's chunk while the session is restored, so the stardust starts with
  // the card's wipe instead of after a download.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("welcome") === "1") void loadWelcomeStory();
  }, []);

  if (phase !== "story" && phase !== "flying") return null;
  return (
    <Suspense fallback={null}>
      <WelcomeStory />
    </Suspense>
  );
}
