import { useEffect, type ComponentProps } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Cable } from "lucide-react";

import { ScrollArea } from "@/shared/ui/scroll-area";
import { SidebarTrigger } from "@/shared/ui/sidebar";
import type { PluginsTab } from "@/shared/lib/types";
import ComingSoon from "@/shared/ui/coming-soon";
import { PLUGINS_PANEL_ID, PLUGINS_TAB_ITEMS, pluginsTabId } from "@/features/plugins/lib/tabs";
import { PluginsTabs } from "./plugins_parts/PluginsTabs";
import SkillsTab from "./SkillsTab";
import McpServersTab from "./McpServersTab";

/** What each tab is for, under the page title. */
const TAB_SUBTITLES: Record<PluginsTab, string> = {
  skills: "Playbooks your agents load when they need them — built in, from the catalogue, or your own.",
  mcp: "Servers that bring tools to your agents. Install one, then switch its tools on per agent.",
  connectors: "Apps your agents can work in on your behalf, signed in as you.",
};

/**
 * The Plugins page (`/plugins`, plan 39): your library of what agents can use,
 * like Claude's and ChatGPT's — browse, install into your library, manage it
 * here; each agent then picks from it on its own page.
 *
 * Three tabs, the open one in the URL (`?tab=`, owned by the route view):
 * Skills (moved here from Settings), MCP servers (per-user install, new), and
 * Connectors (coming soon — what Settings' Plugins stub promised). Laid out like
 * the Automations page: a header with the title and the tab row, the body
 * scrolling beneath it.
 */
export default function PluginsPage({
  tab,
  onTabChange,
  userId,
  skills,
}: {
  tab: PluginsTab;
  onTabChange: (tab: PluginsTab) => void;
  userId: string | null;
  /** The Skills tab's data and actions — the shell's skill library. */
  skills: ComponentProps<typeof SkillsTab>;
}) {
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    const previous = document.title;
    document.title = "Plugins · mAgenticX";
    return () => {
      document.title = previous;
    };
  }, []);

  return (
    <div className="flex h-full flex-col bg-background">
      <header className="relative flex-shrink-0 px-4 pt-4 sm:px-6 sm:pt-6">
        <div className="mx-auto flex w-full max-w-4xl items-start gap-3">
          {/* On mobile the sidebar is an overlay sheet and this page covers
              ChatHeader's own trigger — the same md:hidden toggle Automations
              carries, so there is always a way back to the sidebar. */}
          <SidebarTrigger
            aria-label="Toggle sidebar"
            className="inline-flex h-10 w-10 flex-shrink-0 rounded-xl bg-transparent text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:bg-[hsl(var(--hover-surface-strong))] focus-visible:ring-2 focus-visible:ring-ring md:hidden [&_svg]:size-5 [@media(pointer:coarse)]:size-11"
          />
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
              Plugins
            </h1>
            <p className="mt-0.5 text-sm text-muted-foreground">{TAB_SUBTITLES[tab]}</p>
          </div>
        </div>
        <div className="mx-auto mt-5 w-full max-w-4xl border-b border-border/50 pb-2">
          <PluginsTabs tabs={PLUGINS_TAB_ITEMS} value={tab} onChange={onTabChange} />
        </div>
      </header>

      {/* A Radix scroll area, not a plain overflow div: the skill builder sizes
          itself to the room left in the nearest Radix viewport. */}
      <ScrollArea className="min-h-0 flex-1">
        <div className="px-4 sm:px-6">
          <div
            id={PLUGINS_PANEL_ID}
            role="tabpanel"
            aria-labelledby={pluginsTabId(tab)}
            className="mx-auto w-full max-w-4xl pb-10 pt-5"
          >
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={tab}
                initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0, transition: { duration: 0.2, ease: "easeOut" } }}
                exit={{ opacity: 0, transition: { duration: 0.12, ease: "easeIn" } }}
              >
                {tab === "skills" ? <SkillsTab {...skills} /> : null}
                {tab === "mcp" ? (
                  <McpServersTab userId={userId} onBrowseSkills={() => onTabChange("skills")} />
                ) : null}
                {tab === "connectors" ? (
                  <ComingSoon
                    icon={Cable}
                    title="Connectors"
                    description="Connect the apps you already use — Gmail, Google Drive, calendars and more — so your agents can read and act in them, signed in as you."
                    notes={[
                      "Each connector signs in with your own account (OAuth); its credentials stay yours.",
                      "Until then, MCP servers and skills are how agents reach beyond their built-in tools.",
                    ]}
                  />
                ) : null}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </ScrollArea>
    </div>
  );
}
