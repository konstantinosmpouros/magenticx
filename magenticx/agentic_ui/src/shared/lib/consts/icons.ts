import { createElement, forwardRef } from "react";
import {
  BarChart3,
  BookOpen,
  Bot,
  BrainCircuit,
  Building2,
  Compass,
  FlaskConical,
  Library,
  PenLine,
  Scale,
  Search,
  ShoppingBag,
  Sparkles,
  Telescope,
  Wrench,
  type LucideIcon,
  type LucideProps,
} from "lucide-react";

import { toLucideIconName } from "../lucideIcons";
import { LucideDynamicIcon } from "@/shared/ui/lucide-dynamic-icon";

/** What an agent with no icon, or one Lucide does not have, wears. */
export const DEFAULT_AGENT_ICON: LucideIcon = Building2;

/**
 * The agent icons drawn at once, by kebab-case Lucide name; every other icon
 * is fetched the first time it is drawn (`shared/lib/lucideIcons`).
 *
 * An explicit map rather than `import * as Icons from "lucide-react"`: a
 * namespace import read by a runtime key cannot be tree-shaken, and it put all
 * ~1,500 Lucide icons (752 KB) into the first download (plan 45). These are the
 * icons seen most, so they never flicker in:
 * - the platform agents' class attributes in the agents service
 *   (omni `BrainCircuit`, HR `Building2`, orthodox `BookOpen`, retail `ShoppingBag`);
 * - the starter templates (`features/agents/lib/agentTemplates/`) and the
 *   builder's default, `bot`.
 */
export const AGENT_ICONS: Readonly<Record<string, LucideIcon>> = {
  "book-open": BookOpen,
  bot: Bot,
  "brain-circuit": BrainCircuit,
  "building-2": Building2,
  "chart-column": BarChart3,
  compass: Compass,
  "flask-conical": FlaskConical,
  library: Library,
  "pen-line": PenLine,
  scale: Scale,
  search: Search,
  "shopping-bag": ShoppingBag,
  sparkles: Sparkles,
  telescope: Telescope,
  wrench: Wrench,
};

/** One component per fetched icon, so a name always draws the same type. */
const fetchedIcons = new Map<string, LucideIcon>();

function fetchedIcon(name: string): LucideIcon {
  let Icon = fetchedIcons.get(name);
  if (!Icon) {
    Icon = forwardRef<SVGSVGElement, Omit<LucideProps, "ref">>((props, ref) =>
      createElement(LucideDynamicIcon, { ...props, ref, name, fallback: DEFAULT_AGENT_ICON }),
    );
    Icon.displayName = `LucideIcon(${name})`;
    fetchedIcons.set(name, Icon);
  }
  return Icon;
}

/**
 * The icon component for a stored agent icon: a kebab-case Lucide name
 * (`banknote`), or the PascalCase export name older agents carry
 * (`BrainCircuit`). Falls back to `Building2` when the value is missing, is not
 * a Lucide name, or names an icon Lucide does not have (that last one is only
 * known once fetched, so it draws as the fallback a moment later).
 */
export const mapIcon = (value: string | null | undefined): LucideIcon => {
  const name = toLucideIconName(value);
  if (!name) return DEFAULT_AGENT_ICON;
  // Own keys only: a name like "constructor" must not resolve to something on
  // Object.prototype.
  if (Object.prototype.hasOwnProperty.call(AGENT_ICONS, name)) return AGENT_ICONS[name];
  return fetchedIcon(name);
};
