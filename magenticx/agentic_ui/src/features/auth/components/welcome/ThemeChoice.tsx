// Built from scratch: the story's theme picker is a row of colour discs on the
// night sky; the Settings → General theme cards (panel cards on the app
// surface) would not sit on the sky.
import { useEffect } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useTheme } from "next-themes";
import { useTranslation } from "react-i18next";

import { switchTheme } from "@/features/auth/lib/themeTransition";
import { cn } from "@/shared/lib/utils";
import { orbFor, THEMES } from "@/styles/theme/themes";

import { themeNameKey } from "@/features/auth/lib/welcome";

/**
 * Every theme as a disc of its own preview colours (the ones Settings →
 * General shows). Picking one switches the real theme at once, crossfaded
 * (switchTheme), and the pet above follows it. The discs come in one after
 * another from `delay` (a light stagger).
 */
export function ThemeChoice({ onPicked, delay = 0 }: { onPicked: () => void; delay?: number }) {
  const { t } = useTranslation("auth");
  const reduce = useReducedMotion();
  const { theme, setTheme } = useTheme();
  // Every theme's orb, loaded up front, so the pet never crossfades into a half-loaded image.
  useEffect(() => {
    for (const choice of THEMES) new Image().src = orbFor(choice.id);
  }, []);
  return (
    <div className="grid grid-cols-3 gap-x-4 gap-y-5 sm:grid-cols-6">
      {THEMES.map((choice, i) => {
        const on = theme === choice.id;
        return (
          <motion.div
            key={choice.id}
            className="flex justify-center"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: reduce ? 0 : delay + i * 0.05, duration: 0.35, ease: "easeOut" }}
          >
            <button
              type="button"
              aria-pressed={on}
              onClick={() => {
                switchTheme(setTheme, choice.id, Boolean(reduce));
                onPicked();
              }}
              className="group flex flex-col items-center gap-2 rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              {/* The theme's own preview colours: data from the theme registry, not styling. */}
              <span
                className={cn(
                  "relative grid size-16 place-items-center rounded-full ring-2 ring-offset-4 ring-offset-transparent transition-[box-shadow,transform] duration-200 group-hover:scale-105 motion-reduce:group-hover:scale-100",
                  on ? "ring-[hsl(var(--primary-glow))]" : "ring-white/15",
                )}
                style={{ background: choice.preview.background }}
              >
                <span className="size-9 rounded-full" style={{ background: choice.preview.surface }} />
                <span
                  className="absolute size-4 rounded-full"
                  style={{ background: choice.preview.accent }}
                />
              </span>
              <span className={cn("text-sm", on ? "font-semibold text-white" : "text-white/65")}>
                {t(themeNameKey(choice.id), { defaultValue: choice.label })}
              </span>
            </button>
          </motion.div>
        );
      })}
    </div>
  );
}
