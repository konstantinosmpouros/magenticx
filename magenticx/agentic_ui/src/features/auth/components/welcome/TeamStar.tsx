// Built from scratch: an area of the workspace drawn as a star of the
// welcome's constellation — a glowing orb with the app's own icon for that
// area, its name and one line, unfolding what it can do when tapped — on the
// night sky. The app's cards are panels on the page's surface; these have to
// glow on the sky.
import { useTranslation } from "react-i18next";

import { detailIdOf, launchAt } from "@/features/auth/lib/welcome";
import type { WelcomeArea } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";

import { AfterLanding, Landing } from "./ShootingStar";

/**
 * The orb itself: violet in the theme's primary, or cyan (the welcome's
 * "for you" glow) when a picked interest leads here. A ring marks the open one.
 */
export function StarOrb({ area, open, size = "md" }: { area: WelcomeArea; open: boolean; size?: "md" | "sm" }) {
  const Icon = area.icon;
  return (
    <span
      className={cn(
        "relative grid place-items-center rounded-full border bg-black/40 text-white transition-transform duration-150 group-hover:scale-[1.06] motion-reduce:group-hover:scale-100",
        size === "md" ? "size-[50px]" : "size-11",
        area.forYou
          ? "border-[hsl(var(--welcome-for-you)/0.5)] bg-[radial-gradient(circle,hsl(var(--welcome-for-you)/0.85)_0%,hsl(var(--welcome-for-you)/0.22)_72%)] shadow-[0_0_34px_10px_hsl(var(--welcome-for-you)/0.45)]"
          : "border-white/25 bg-[radial-gradient(circle,hsl(var(--primary)/0.7)_0%,hsl(var(--primary)/0.2)_72%)] shadow-[0_0_28px_6px_hsl(var(--primary)/0.4)]",
        open && "ring-2 ring-white/80 ring-offset-2 ring-offset-transparent",
      )}
    >
      <Icon className={size === "md" ? "size-5" : "size-[18px]"} aria-hidden="true" />
    </span>
  );
}

/** The "For you" mark beside a name, in the welcome's cyan. */
export function ForYouMark() {
  const { t } = useTranslation("auth");
  return (
    <span className="whitespace-nowrap rounded-full bg-[hsl(var(--welcome-for-you)/0.18)] px-[7px] py-px text-[9.5px] font-bold uppercase leading-4 tracking-[0.06em] text-[hsl(var(--welcome-for-you-ink))]">
      {t("welcome.forYou")}
    </span>
  );
}

/** An area's name with its mark and its one line. */
export function AreaLabel({ area, align = "center" }: { area: WelcomeArea; align?: "center" | "left" }) {
  const center = align === "center";
  return (
    <>
      <span className={cn("flex flex-wrap items-center gap-1.5", center && "justify-center")}>
        <span className="text-[15px] font-semibold leading-5 tracking-[-0.01em] text-white">{area.name}</span>
        {area.forYou ? <ForYouMark /> : null}
      </span>
      <span className={cn("mt-[3px] block text-[12px] leading-[1.35] text-white/65", center && "mx-auto max-w-[210px] text-balance")}>
        {area.line}
      </span>
    </>
  );
}

/**
 * What a tapped star can do, unfolding right under its line: Omni's prompts
 * to try (quoted) or two lines of what you can do there. It opens with the
 * grid-rows trick (0fr to 1fr, so no height has to be measured) and a fade;
 * under reduced motion it is simply there. Folded, it is hidden from
 * assistive tech too (it holds nothing focusable), so a screen reader meets
 * it only once it is open.
 */
export function AreaDetail({ area, open, id, align = "center" }: { area: WelcomeArea; open: boolean; id: string; align?: "center" | "left" }) {
  const center = align === "center";
  return (
    <div
      id={id}
      aria-hidden={!open}
      className={cn(
        "grid w-full transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
      )}
    >
      <ul className={cn("min-h-0 overflow-hidden", center && "mx-auto max-w-[210px]")}>
        {area.lines.map((line, i) => (
          <li
            key={line}
            className={cn(
              "flex gap-1.5 text-[12px] leading-4 text-white/90",
              i === 0 ? "pt-2" : "pt-1",
              center ? "justify-center text-balance" : "items-baseline",
            )}
          >
            {area.quoted ? (
              <span className="italic">“{line}”</span>
            ) : (
              <>
                {center ? null : (
                  <span aria-hidden className="size-1 shrink-0 translate-y-[-2px] rounded-full bg-[hsl(var(--welcome-for-you))]" />
                )}
                <span>{line}</span>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

type StarProps = {
  area: WelcomeArea;
  /** Its place in the landing order. */
  index: number;
  /** Where its shooting star comes from, relative to where it lands (px). */
  from: { x: number; y: number };
  open: boolean;
  onToggle: () => void;
  className?: string;
};

/**
 * One star of the constellation: it falls in as a shooting star and becomes
 * the orb where it lands, then its label fades in. The orb and label are one
 * button, so it is easy to hit; tapping it unfolds what it can do right under
 * the label, and tapping again folds it.
 */
export function TeamStar({ area, index, from, open, onToggle, className }: StarProps) {
  const { t } = useTranslation("auth");
  const detailId = detailIdOf(area);
  return (
    <div className={cn("flex flex-col items-center", className)}>
      <button
        type="button"
        data-team-star=""
        aria-expanded={open}
        aria-controls={detailId}
        aria-label={t("welcome.starDetail", { name: area.name })}
        onClick={onToggle}
        className="group flex w-full flex-col items-center rounded-2xl text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
      >
        <Landing delay={launchAt(index)} from={from}>
          <StarOrb area={area} open={open} />
        </Landing>
        <AfterLanding i={index} className="mt-2.5 w-full">
          <AreaLabel area={area} />
        </AfterLanding>
      </button>
      <AreaDetail area={area} open={open} id={detailId} />
    </div>
  );
}
