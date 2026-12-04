import { memo } from "react";

import { NightSky } from "@/features/auth/components/NightSky";

/**
 * The sign-in sky: a night sky in every theme (styles/login.css), its nebula
 * and horizon tinted by the theme's orb hues, the stars and falling stars on
 * one canvas (NightSky). The sign-in page sits on it, and the first-visit
 * story (welcome/WelcomeStory) carries on over a copy of it. Memoized so
 * state changes never re-render it.
 */
export const LoginSky = memo(
  () => (
    <div className="login-sky" aria-hidden="true">
      <div className="login-nebula login-nebula-1" />
      <div className="login-nebula login-nebula-2" />
      <div className="login-nebula login-nebula-3" />
      <div className="login-horizon" />
      <NightSky className="login-stars" />
    </div>
  ),
  () => true,
);
LoginSky.displayName = "LoginSky";
