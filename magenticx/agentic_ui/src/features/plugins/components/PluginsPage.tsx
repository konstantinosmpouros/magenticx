import { useEffect, useState, type ComponentProps } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Library, Plus } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { ScrollArea } from "@/shared/ui/scroll-area";
import { SidebarTrigger } from "@/shared/ui/sidebar";
import type { PluginsTab } from "@/shared/lib/types";
import { PLUGINS_PANEL_ID, PLUGINS_TAB_ITEMS, pluginsTabId } from "@/features/plugins/lib/tabs";
import { PluginsTabs } from "./plugins_parts/PluginsTabs";
import SkillsTab from "./SkillsTab";
import McpServersTab from "./McpServersTab";

/**
 * The Plugins page (`/plugins`, plan 39): your library of what agents can use,
 * like Claude's and ChatGPT's — browse, install into your library, manage it
 * here; each agent then picks from it on its own page.
 *
 * Two tabs, the open one in the URL (`?tab=`, owned by the route view): Skills
 * and MCP servers. The header carries the title and the open tab's actions.
 * Skills: Browse catalogue and New skill, which open the tab's inner pages (on
 * a phone, New skill alone, as a `+`; Browse sits by the skills heading); they
 * step aside while an inner page is open, since that page names itself and has
 * its own way back. MCP servers: New MCP server, which opens the add dialog
 * (plan 46) that the MCP tab owns.
 * The body scrolls beneath the header.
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
  const onList = skills.view === "list";
  // The header actions fade on the panel's beat; transform and opacity only.
  const actionsMotion = {
    initial: reduceMotion ? { opacity: 0 } : { opacity: 0, y: 4 },
    animate: { opacity: 1, y: 0, transition: { duration: 0.2, ease: "easeOut" as const } },
    exit: { opacity: 0, transition: { duration: 0.12, ease: "easeIn" as const } },
  };
  const [mcpAddOpen, setMcpAddOpen] = useState(false);

  useEffect(() => {
    const previous = document.title;
    document.title = "Plugins · mAgenticX";
    return () => {
      document.title = previous;
    };
  }, []);

  return (
    <div className="flex h-full flex-col bg-background">
      <header className="relative flex-shrink-0 px-4 pt-4 sm:px-6 sm:pt-8">
        <div className="mx-auto flex min-h-11 w-full max-w-4xl items-center gap-2 sm:min-h-9 sm:gap-3">
          {/* On mobile the sidebar is an overlay sheet and this page covers
              ChatHeader's own trigger — the same md:hidden toggle Automations
              carries, so there is always a way back to the sidebar. */}
          <SidebarTrigger
            aria-label="Toggle sidebar"
            className="-ml-1.5 inline-flex h-10 w-10 flex-shrink-0 rounded-xl bg-transparent text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:bg-[hsl(var(--hover-surface-strong))] focus-visible:ring-2 focus-visible:ring-ring md:hidden [&_svg]:size-5"
          />
          <h1 className="min-w-0 flex-1 text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            Plugins
          </h1>
          {/* The actions belong to the open tab, so they change with it — on the
              same beat as the panel below (out 120ms, in 200ms, one at a time),
              never a hard swap. Keyed by what they are, not by the tab alone, so
              opening an inner page fades them out the same way. */}
          <AnimatePresence mode="wait" initial={false}>
          {tab === "mcp" ? (
            <motion.div key="mcp-actions" {...actionsMotion} className="flex flex-shrink-0 items-center gap-2">
              <Button
                type="button"
                data-tour="plugins-mcp-add"
                onClick={() => setMcpAddOpen(true)}
                className="hidden h-9 gap-1.5 rounded-full px-4 text-[13.5px] font-semibold transition-[background-color,transform] active:scale-[0.97] sm:inline-flex"
              >
                <Plus aria-hidden />
                New MCP server
              </Button>
              <Button
                type="button"
                size="icon"
                aria-label="New MCP server"
                data-tour="plugins-mcp-add"
                onClick={() => setMcpAddOpen(true)}
                className="h-11 w-11 rounded-xl transition-[background-color,transform] active:scale-[0.94] sm:hidden"
              >
                <Plus aria-hidden />
              </Button>
            </motion.div>
          ) : onList ? (
            <motion.div key="skills-actions" {...actionsMotion} className="flex flex-shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => skills.onOpenView("global")}
                className="hidden h-9 gap-1.5 rounded-full px-4 text-[13.5px] font-semibold transition-[background-color,transform] active:scale-[0.97] sm:inline-flex"
              >
                <Library aria-hidden />
                Browse catalogue
              </Button>
              <Button
                type="button"
                data-tour="plugins-skills-add"
                onClick={() => skills.onOpenView("create")}
                className="hidden h-9 gap-1.5 rounded-full px-4 text-[13.5px] font-semibold transition-[background-color,transform] active:scale-[0.97] sm:inline-flex"
              >
                <Plus aria-hidden />
                New skill
              </Button>
              <Button
                type="button"
                size="icon"
                aria-label="New skill"
                data-tour="plugins-skills-add"
                onClick={() => skills.onOpenView("create")}
                className="h-11 w-11 rounded-xl transition-[background-color,transform] active:scale-[0.94] sm:hidden"
              >
                <Plus aria-hidden />
              </Button>
            </motion.div>
          ) : null}
          </AnimatePresence>
        </div>
        <div className="mx-auto mt-3 w-full max-w-4xl border-b border-border/60 pb-3 sm:mt-5">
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
            className="mx-auto w-full max-w-4xl pb-16 pt-5"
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
                  <McpServersTab
                    userId={userId}
                    addOpen={mcpAddOpen}
                    onAddOpenChange={setMcpAddOpen}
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
