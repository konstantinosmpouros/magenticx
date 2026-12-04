// Built from scratch: an agent drawn as a star of the welcome's constellation
// (glowing when picked for you, dashed when it is your own to build) — the
// agent cards elsewhere in the app are panels, not stars on a night sky.
import { AnimatePresence, motion } from "framer-motion";

import type { WelcomeTeamMember } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";

type StarProps = { member: WelcomeTeamMember; open: boolean; onToggle: () => void };

/** One star: tap it to see what that agent can do. */
export function TeamStar({ member, open, onToggle }: StarProps) {
  const Icon = member.icon;
  return (
    <button
      type="button"
      data-team-star=""
      aria-expanded={open}
      aria-label={`${member.name}: what it can do`}
      onClick={onToggle}
      className="group relative grid size-12 shrink-0 place-items-center rounded-full after:absolute after:-inset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
    >
      {member.own ? null : (
        <span
          className={cn(
            "absolute inset-0 rounded-full blur-md",
            member.forYou ? "bg-[hsl(var(--primary-glow)/0.55)]" : "bg-white/15",
          )}
        />
      )}
      <span
        className={cn(
          "relative grid size-11 place-items-center rounded-full border backdrop-blur-sm transition-transform duration-150 group-hover:scale-110 motion-reduce:group-hover:scale-100",
          member.own
            ? "border-dashed border-white/45 text-white/70"
            : member.forYou
              ? "border-[hsl(var(--primary-glow)/0.8)] bg-white/15 text-white"
              : "border-white/20 bg-white/[0.06] text-white/80",
          open && "ring-2 ring-white/70 ring-offset-2 ring-offset-transparent",
        )}
      >
        <Icon className="size-5" aria-hidden="true" />
      </span>
    </button>
  );
}

/** A star's name, its "For you" mark, and its description or (tapped) what to ask it. */
export function TeamLabel({ member, open, center }: { member: WelcomeTeamMember; open: boolean; center?: boolean }) {
  return (
    <div className={cn("min-w-0", center ? "text-center" : "text-left")}>
      <div
        className={cn(
          "flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-white",
          center && "justify-center",
        )}
      >
        {member.name}
        {member.forYou ? (
          <span className="whitespace-nowrap rounded-full bg-[hsl(var(--primary-glow)/0.25)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--primary-glow))]">
            For you
          </span>
        ) : null}
      </div>
      <AnimatePresence mode="wait" initial={false}>
        {open ? (
          <motion.ul
            key="examples"
            className="mt-1.5 space-y-1"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
          >
            {member.examples.map((example) => (
              <li key={example} className="text-[13px] leading-snug text-white/90">
                {member.own ? example : `“${example}”`}
              </li>
            ))}
          </motion.ul>
        ) : (
          <motion.p
            key="description"
            className="mt-0.5 line-clamp-2 text-[13px] leading-snug text-white/60"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
          >
            {member.description}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}
