import { useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AnimatePresence, motion, useReducedMotion, type Variants } from "framer-motion";
import { useTranslation } from "react-i18next";
import {
  CalendarClock,
  ChevronDown,
  CircleAlert,
  FileText,
  Languages,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import { AgentMapIcon } from "@/shared/ui/agent-map-icon";
import { BrandLogo } from "@/shared/ui/brand-logo";
import { PlanIcon } from "@/shared/ui/plan-icon";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { beginSignIn, restoreSessionWhenReachable } from "@/shared/lib/api";
import { loadSession, saveSession, updateSession } from "@/shared/lib/authStorage";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { PRODUCT_NAME } from "@/shared/lib/consts";
import { readDeletionNotice } from "@/features/settings/lib/accountDeletion";
import LanguageDialog from "@/features/settings/components/LanguageDialog";
import { AccountChoiceDialog } from "@/features/auth/components/AccountChoiceDialog";
import { LoginSky } from "@/features/auth/components/LoginSky";
import { SignInButton } from "@/features/auth/components/SignInButton";
import { useAccountChoice } from "@/features/auth/hooks/useAccountChoice";
import { useSignInOptions } from "@/features/auth/hooks/useSignInOptions";
import {
  microsoftOnly,
  signInOptionKey,
  type SignInOption,
} from "@/features/auth/lib/signInOptions";
import { BACK_PAUSE_MS } from "@/features/auth/lib/welcome";
import { useWelcomeStore } from "@/shared/stores/welcomeStore";

// The reasons a bounced SSO callback (?sso=<reason>) can carry; each is a key
// under `login.sso` in the auth catalogue. `conflict`: a first sign-in whose
// username or email already belongs to another account. Accounts are matched
// by the provider's account id only, never by email, so it needs an administrator
// rather than a retry. `open_session`: "another account" was chosen, but the
// provider would not end the session that is open there. Anything else reads as
// `unknown`. The first three name Microsoft; `login.ssoNeutral` words them
// without it for the other providers.
const SSO_REASONS = ["failed", "denied", "conflict", "disabled", "open_session"] as const;
type SsoReason = (typeof SSO_REASONS)[number] | "unknown";
const NEUTRAL_SSO_REASONS: readonly SsoReason[] = ["failed", "denied", "conflict"];

function ssoReason(raw: string): SsoReason {
  return (SSO_REASONS as readonly string[]).includes(raw) ? (raw as SsoReason) : "unknown";
}

// What the product does, beside the card on wide screens. The plan and the
// agent map wear the same marks as their buttons in the app.
// `id` names the pair of keys under `login.highlights` in the auth catalogue.
const HIGHLIGHTS: { icon: ComponentType<{ className?: string }>; id: "plans" | "agents" | "files" }[] = [
  { icon: PlanIcon, id: "plans" },
  { icon: AgentMapIcon, id: "agents" },
  { icon: FileText, id: "files" },
];

/** An inline notice in the card: a sign-in that bounced, or what happens next. */
function LoginNotice({
  tone,
  icon: Icon,
  title,
  children,
}: {
  tone: "error" | "info";
  icon: LucideIcon;
  title: string;
  children: ReactNode;
}) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "flex gap-3 rounded-2xl border px-4 py-3 text-left",
        tone === "error"
          ? "border-destructive/25 bg-destructive/[0.07]"
          : "border-primary/20 bg-primary/[0.06]",
      )}
    >
      <Icon
        className={cn(
          "mt-0.5 h-4 w-4 shrink-0",
          tone === "error" ? "text-destructive" : "text-primary",
        )}
        aria-hidden="true"
      />
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm font-semibold text-foreground">{title}</p>
        <p className="text-[13px] leading-relaxed text-foreground/75">{children}</p>
      </div>
    </div>
  );
}

type LoginProps = {
  /**
   * Render as inert wallpaper. The cookie-consent gate in App.tsx mounts this
   * page behind a blur purely for looks, but a live Login is not decoration:
   * its session-restore effect calls `window.location.assign("/")`, which —
   * once the user has a valid session cookie but no persisted consent — puts
   * the app in an infinite reload loop that makes signing in impossible.
   * Decorative instances therefore skip every effect with a side effect
   * (navigation, document.title, query-string rewriting).
   */
  decorative?: boolean;
};

/**
 * The sign-in page. Single sign-on is the only way in (plan 29 removed
 * username/password), so the page is one action per identity provider the
 * bridge runs (`/auth/config`, in its order): Microsoft's own button for Entra,
 * a neutral one for any OpenID Connect IdP, and texts that name Microsoft only
 * when it is the only choice. The password, MFA and any conditional-access
 * policy all happen at the provider; the bridge's callback mints the session
 * and lands the user back in the app.
 *
 * A sign-in that found an account already open at the provider comes back to
 * `/login?choice=<id>`: the page then asks which account to use, over the card.
 *
 * It is always night here: the product's logo and a few lines on what it does
 * on one side (stacked above on narrow screens), light on the sky in every
 * theme, and the sign-in card, night-tinted glass rimmed and lit in the
 * active theme's hues, on the other (styles/login.css, NightSky).
 *
 * A brand-new account comes back from Microsoft to `/login?welcome=1` (plan
 * 49). Then, once the session is restored, the page does not reload into the
 * app: it pauses on the signed-in page, turns its card to stardust (its own
 * `dissolving` state, styles/welcome.css) and starts the welcome story, which
 * app/WelcomeOverlay draws over this sky and which opens the chat itself.
 */
export default function Login({ decorative = false }: LoginProps = {}) {
  const reduceMotion = useReducedMotion();
  const navigate = useNavigate();
  const headingId = useId();
  const moreOptionsId = useId();
  const { t } = useTranslation("auth");
  const format = useFormatters();
  const [languageOpen, setLanguageOpen] = useState(false);
  // "Add another account": the caller is already signed in and wants a second
  // session parked alongside the first, so the restore-and-redirect below must
  // be skipped and the sign-in must be started with park=true.
  const addAccountMode = new URLSearchParams(window.location.search).get("add") === "1";
  // A brand-new account's first landing (plan 49): only a hint — the welcome
  // starts only if the session restores; without one this is a normal sign-in page.
  const [welcomeHint] = useState(
    () =>
      !decorative && !addAccountMode && new URLSearchParams(window.location.search).get("welcome") === "1",
  );
  // The card turning to stardust as the welcome starts; the column and footer fade with it.
  const [dissolving, setDissolving] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  // Read when the dissolve starts, not a dependency: a change mid-restore must not restart it.
  const reduceMotionRef = useRef(reduceMotion);
  useEffect(() => {
    reduceMotionRef.current = reduceMotion;
  }, [reduceMotion]);
  // An account is already open at the provider: ask which one to use.
  const accountChoice = useAccountChoice(!decorative);
  const askingAccount = accountChoice.asking;
  // The sign-in buttons; null until the bridge has said which providers it runs.
  const { options: signInChoices } = useSignInOptions();
  // Name Microsoft in the texts only once it is known to be the only provider.
  const namesMicrosoft = signInChoices !== null && microsoftOnly(signInChoices);
  // The button whose provider the browser is being handed to, set so a second
  // click can't start a second flow while the page unloads.
  const [redirectingKey, setRedirectingKey] = useState<string | null>(null);
  const redirecting = redirectingKey !== null;
  // Several providers, always in the bridge's order (IDENTITY_PROVIDERS): with
  // three or more, the first as one button and the rest one click away.
  const [allOptions, setAllOptions] = useState(false);
  const folded = signInChoices !== null && signInChoices.length > 2;
  // Why the OIDC callback bounced back (?sso=<reason>), read once on arrival and
  // shown in the card until the page is left. The effect below drops it from
  // the URL.
  // Kept as a reason code, translated at render, so switching the language
  // on this page also switches the notice.
  const [ssoError] = useState<SsoReason | null>(() => {
    if (decorative) return null;
    const reason = new URLSearchParams(window.location.search).get("sso");
    return reason ? ssoReason(reason) : null;
  });
  // Arriving straight after "Delete account" (plan 32): what happens next.
  const [deletionNotice] = useState(() =>
    decorative ? null : readDeletionNotice(window.location.search),
  );

  // Drop the ?sso=<reason> the OIDC callback bounced back with, once it is on screen.
  useEffect(() => {
    if (decorative) return;
    const params = new URLSearchParams(window.location.search);
    const reason = params.get("sso");
    if (reason) {
      // Drop only `sso`, so a refresh doesn't show it again. `add` must survive:
      // a refused "add another account" comes back as ?add=1&sso=…, and losing
      // it would flip this page out of add mode — where it restores the
      // signed-in account and reloads into the app, hiding the reason it was refused.
      params.delete("sso");
      const rest = params.toString();
      window.history.replaceState(
        {},
        "",
        rest ? `${window.location.pathname}?${rest}` : window.location.pathname,
      );
    }
  }, [decorative]);

  // The deletion notice is on screen: drop its query too.
  useEffect(() => {
    if (decorative) return;
    const notice = readDeletionNotice(window.location.search);
    if (!notice) return;
    const params = new URLSearchParams(window.location.search);
    params.delete("deletion");
    params.delete("on");
    const rest = params.toString();
    window.history.replaceState(
      {},
      "",
      rest ? `${window.location.pathname}?${rest}` : window.location.pathname,
    );
  }, [decorative]);

  useEffect(() => {
    if (decorative) return;
    const previous = document.title;
    document.title = t("login.documentTitle");
    return () => {
      document.title = previous;
    };
  }, [decorative, t]);

  // Coming back from Microsoft with the browser's Back button restores this page
  // from the back-forward cache, frozen mid-redirect. Re-arm the button then,
  // or it stays disabled with a spinner that will never resolve.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setRedirectingKey(null);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  useEffect(() => {
    if (decorative) {
      // The consent-gate wallpaper instance: restoring here would redirect
      // to "/", which re-mounts the gate and reloads forever.
      return;
    }
    if (addAccountMode) {
      // A valid session exists on purpose here; restoring it would bounce
      // the user straight back to the app instead of letting them add one.
      return;
    }
    if (askingAccount) {
      // The question comes first. A link from Settings asks it here too, with its
      // session alive: restoring that one would leave before the answer.
      return;
    }
    const controller = new AbortController();
    let dissolveTimer = 0;
    const run = async () => {
      try {
        const existing = loadSession();
        // Retried until the bridge answers. This page is often reached straight
        // after waking from sleep, before the network is back; a single attempt
        // then failed and left a user with a valid session looking at the
        // sign-in button until they reloaded. Stops when the page unmounts.
        const restored = await restoreSessionWhenReachable({ signal: controller.signal });
        if (
          !controller.signal.aborted &&
          restored?.authenticated &&
          restored.user &&
          restored.user.id
        ) {
          const ttlSeconds =
            typeof restored.tokenTtl === "number" && restored.tokenTtl > 0
              ? restored.tokenTtl
              : 3600;
          saveSession(restored.user, ttlSeconds * 1000);
          if (existing) {
            updateSession({
              lastConversationId: existing.lastConversationId,
              selectedAgent: existing.selectedAgent,
              isPrivateMode: existing.isPrivateMode,
            });
          }
          if (welcomeHint) {
            // The welcome (plan 49) keeps this page: the pet's flight into the
            // chat needs it. No previous account can leak here: a brand-new
            // account's first landing in a fresh tab has none (decision 2).
            // Drop the hint, so a refresh mid-story is an ordinary sign-in.
            const params = new URLSearchParams(window.location.search);
            params.delete("welcome");
            const rest = params.toString();
            window.history.replaceState(
              {},
              "",
              rest ? `${window.location.pathname}?${rest}` : window.location.pathname,
            );
            // A beat on the signed-in sign-in page, then the card turns to stars.
            dissolveTimer = window.setTimeout(() => {
              const box = cardRef.current?.getBoundingClientRect();
              setDissolving(true);
              useWelcomeStore
                .getState()
                .start(
                  box && !reduceMotionRef.current
                    ? { top: box.top, left: box.left, width: box.width, height: box.height }
                    : null,
                );
            }, BACK_PAUSE_MS);
            return;
          }
          // A HARD navigation, not a router push. The workspace store is
          // module-level, so a client-side navigate can arrive at "/" still
          // holding a previous account's userId, and every request keyed on it
          // is then rejected. Reloading starts from the session that exists.
          window.location.assign("/");
        }
      } catch (error) {
        // An abort is just the page unmounting mid-retry, not a failure.
        if (!controller.signal.aborted) console.error("Session restore failed:", error);
      }
    };
    void run();
    return () => {
      controller.abort();
      window.clearTimeout(dissolveTimer);
    };
  }, [navigate, addAccountMode, askingAccount, decorative, welcomeHint]);

  const handleSignIn = (option: SignInOption) => {
    if (redirecting) return;
    setRedirectingKey(signInOptionKey(option));
    beginSignIn({ provider: option.id, park: addAccountMode });
  };

  const deletionDate = deletionNotice?.scheduledFor
    ? format.date(deletionNotice.scheduledFor, { weekday: "long", year: "numeric", month: "long", day: "numeric" })
    : "";

  // Staggered entrance: the container reveals children one after another;
  // each child fades up. Reduced motion collapses offsets to a plain fade.
  const containerVariants: Variants = {
    hidden: {},
    show: {
      transition: reduceMotion
        ? { staggerChildren: 0 }
        : { staggerChildren: 0.07, delayChildren: 0.1 },
    },
  };
  const itemVariants: Variants = {
    hidden: reduceMotion ? { opacity: 0 } : { opacity: 0, y: 14 },
    show: {
      opacity: 1,
      y: 0,
      transition: { duration: 0.4, ease: EASE_ENTER },
    },
  };

  return (
    <div className="relative isolate flex min-h-[100dvh] flex-col text-foreground">
      <LoginSky />

      <main
        aria-labelledby={headingId}
        className="flex flex-1 items-center justify-center px-4 py-10 sm:px-8 lg:px-12"
      >
        <motion.div
          variants={containerVariants}
          initial="hidden"
          animate="show"
          className="login-layout grid w-full max-w-[28rem] items-center gap-8 sm:gap-10 lg:max-w-[68rem] lg:grid-cols-[minmax(0,1fr)_28rem] lg:gap-20"
        >
          {/* The product: its logo, its name, what it is. This column sits
              on the night sky, so its text is light in every theme. */}
          <div
            data-welcome-fade={dissolving}
            className="flex flex-col items-center text-center lg:items-start lg:text-left"
          >
            <motion.div variants={itemVariants} className="login-logo">
              <span aria-hidden="true" className="login-logo-glow" />
              {/* Decorative: the product name is right below it. */}
              <BrandLogo on="dark" className="h-14 w-14 lg:h-20 lg:w-20" />
            </motion.div>
            <motion.p
              variants={itemVariants}
              className="mt-5 text-[2rem] font-semibold leading-none tracking-[-0.03em] text-white lg:mt-8 lg:text-[3.25rem]"
            >
              {PRODUCT_NAME}
            </motion.p>
            <motion.p
              variants={itemVariants}
              className="mt-3 max-w-[22rem] text-balance text-sm leading-relaxed text-white/70 lg:mt-4 lg:max-w-md lg:text-lg"
            >
              {t("login.tagline")}
            </motion.p>

            <ul className="mt-12 hidden max-w-[30rem] space-y-6 lg:block">
              {HIGHLIGHTS.map(({ icon: Icon, id }) => (
                <motion.li key={id} variants={itemVariants} className="flex gap-4">
                  <span
                    aria-hidden="true"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.06] text-[hsl(var(--primary-glow))] backdrop-blur-sm"
                  >
                    <Icon className="h-[18px] w-[18px]" />
                  </span>
                  <div className="min-w-0 pt-0.5">
                    <p className="text-sm font-semibold text-white">{t(`login.highlights.${id}Title`)}</p>
                    <p className="mt-0.5 text-sm leading-relaxed text-white/65">
                      {t(`login.highlights.${id}Body`)}
                    </p>
                  </div>
                </motion.li>
              ))}
            </ul>
          </div>

          {/* The sign-in card: night-tinted glass over the sky, rimmed and lit
              in the theme's hues (styles/login.css). Its glow quickens while
              the browser is handed to the identity provider. */}
          <motion.div
            ref={cardRef}
            variants={itemVariants}
            className="login-shell login-glass-night dark"
            data-busy={redirecting}
            data-dissolve={dissolving}
          >
            <div aria-hidden="true" className="login-card-glow" />
            <div className="login-card px-6 py-9 sm:px-10 sm:py-11">
              <div aria-hidden="true" className="login-card-sheen" />

              <div className="relative flex flex-col gap-6">
                <div className="space-y-2 text-center">
                  <p className="flex items-center justify-center gap-3 text-[11px] font-semibold uppercase tracking-[0.28em] text-[hsl(var(--primary-glow))]">
                    <span
                      aria-hidden="true"
                      className="h-px w-6 bg-gradient-to-r from-transparent to-current opacity-60"
                    />
                    {addAccountMode ? t("login.eyebrowAccounts") : t("login.eyebrowWelcome")}
                    <span
                      aria-hidden="true"
                      className="h-px w-6 bg-gradient-to-l from-transparent to-current opacity-60"
                    />
                  </p>
                  <h1
                    id={headingId}
                    className="text-balance text-[1.625rem] font-semibold leading-tight tracking-[-0.02em] text-foreground"
                  >
                    {addAccountMode ? t("login.titleAdd") : t("login.title")}
                  </h1>
                  <p className="text-balance text-sm leading-relaxed text-muted-foreground">
                    {addAccountMode
                      ? t(namesMicrosoft ? "login.subtitleAdd" : "login.subtitleAddNeutral")
                      : t(namesMicrosoft ? "login.subtitle" : "login.subtitleNeutral")}
                  </p>
                </div>

                {ssoError ? (
                  <LoginNotice
                    tone="error"
                    icon={CircleAlert}
                    title={t(namesMicrosoft ? "login.ssoTitle" : "login.ssoTitleNeutral")}
                  >
                    {!namesMicrosoft && NEUTRAL_SSO_REASONS.includes(ssoError)
                      ? t(`login.ssoNeutral.${ssoError as "failed" | "denied" | "conflict"}`)
                      : t(`login.sso.${ssoError}`)}
                  </LoginNotice>
                ) : null}

                {deletionNotice ? (
                  <LoginNotice
                    tone="info"
                    icon={CalendarClock}
                    title={t("login.deletion.title")}
                  >
                    {deletionDate
                      ? t("login.deletion.onDate", { date: deletionDate })
                      : t("login.deletion.noDate")}
                  </LoginNotice>
                ) : null}

                <div className="space-y-3">
                  {signInChoices === null ? (
                    // The bridge has not said yet which providers it runs: hold
                    // the button's place rather than show one and swap it.
                    <div
                      role="status"
                      aria-label={t("login.loadingOptions")}
                      className="h-12 w-full animate-pulse rounded-xl bg-muted motion-reduce:animate-none"
                    />
                  ) : (
                    <div role="group" aria-label={t("login.options")} className="space-y-2.5">
                      {(folded ? signInChoices.slice(0, 1) : signInChoices).map((option) => {
                        const key = signInOptionKey(option);
                        return (
                          <SignInButton
                            key={key}
                            option={option}
                            busy={redirectingKey === key}
                            disabled={redirecting}
                            onClick={() => handleSignIn(option)}
                          />
                        );
                      })}
                      {folded ? (
                        <>
                          <button
                            type="button"
                            onClick={() => setAllOptions((open) => !open)}
                            aria-expanded={allOptions}
                            aria-controls={moreOptionsId}
                            className="mx-auto flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-ring"
                          >
                            {allOptions
                              ? t("login.fewerOptions")
                              : t("login.moreOptions", { count: signInChoices.length - 1 })}
                            <ChevronDown
                              aria-hidden="true"
                              className={cn(
                                "h-4 w-4 transition-transform duration-200 ease-out motion-reduce:transition-none",
                                allOptions && "rotate-180",
                              )}
                            />
                          </button>
                          <AnimatePresence initial={false}>
                            {allOptions ? (
                              <motion.div
                                id={moreOptionsId}
                                key="more"
                                initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
                                animate={{ opacity: 1, y: 0, transition: { duration: 0.22, ease: "easeOut" } }}
                                exit={{ opacity: 0, transition: { duration: 0.14, ease: "easeIn" } }}
                                className="space-y-2.5"
                              >
                                {signInChoices.slice(1).map((option) => {
                                  const key = signInOptionKey(option);
                                  return (
                                    <SignInButton
                                      key={key}
                                      option={option}
                                      busy={redirectingKey === key}
                                      disabled={redirecting}
                                      onClick={() => handleSignIn(option)}
                                    />
                                  );
                                })}
                              </motion.div>
                            ) : null}
                          </AnimatePresence>
                        </>
                      ) : null}
                    </div>
                  )}
                  <p className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    {t(namesMicrosoft ? "login.secure" : "login.secureNeutral")}
                  </p>
                </div>

                {addAccountMode ? (
                  // The user is still signed in here — adding an account is optional,
                  // and a refused attempt must never leave them stranded on this page.
                  <div className="text-center">
                    <button
                      type="button"
                      onClick={() => window.location.assign("/")}
                      className="rounded-md px-2 py-1 text-sm font-medium text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline focus-ring"
                    >
                      {t("login.cancelAdd")}
                    </button>
                  </div>
                ) : null}

                <div
                  aria-hidden="true"
                  className="h-px bg-gradient-to-r from-transparent via-border to-transparent"
                />
                <p className="-mt-1 text-balance text-center text-xs leading-relaxed text-muted-foreground">
                  {t("login.noAccess")}
                </p>
              </div>
            </div>
          </motion.div>
        </motion.div>
      </main>

      <footer data-welcome-fade={dissolving} className="px-4 pb-6 text-center text-xs text-white/60">
        <nav aria-label={t("login.legal")} className="inline-flex items-center gap-2">
          <Link
            to="/terms"
            className="rounded-sm underline-offset-4 transition-colors hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >
            {t("login.terms")}
          </Link>
          <span aria-hidden="true">·</span>
          <Link
            to="/privacy"
            className="rounded-sm underline-offset-4 transition-colors hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >
            {t("login.privacy")}
          </Link>
          {decorative ? null : (
            <>
              <span aria-hidden="true">·</span>
              {/* Before sign-in the choice is kept on this device only; the
                  account picks it up after sign-in (useUiLanguageSync). */}
              <button
                type="button"
                onClick={() => setLanguageOpen(true)}
                className="inline-flex items-center gap-1 rounded-sm underline-offset-4 transition-colors hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                <Languages className="h-3.5 w-3.5" aria-hidden="true" />
                {t("login.language")}
              </button>
            </>
          )}
        </nav>
      </footer>
      {decorative ? null : (
        <LanguageDialog open={languageOpen} onClose={() => setLanguageOpen(false)} userId={null} />
      )}
      {accountChoice.choice ? (
        <AccountChoiceDialog
          choice={accountChoice.choice}
          answered={accountChoice.answered}
          onAnswer={accountChoice.answer}
        />
      ) : null}
    </div>
  );
}
