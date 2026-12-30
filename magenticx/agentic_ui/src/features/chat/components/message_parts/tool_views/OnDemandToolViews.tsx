/**
 * What the agent looked up of its own tools, as a row of small marks: the
 * services it found with how many tools each has, or the tools it got ready,
 * by name. Never a definition: that is the agent's reading (`lib/onDemandTools`).
 */
import type { ReactNode } from "react";
import { Wrench } from "lucide-react";

import type { McpToolOrigin } from "@/features/chat/lib/mcpToolDirectory";
import { useMcpToolOriginOf } from "@/features/chat/lib/mcpToolOriginContext";
import { foundSources, type LoadedTool } from "@/features/chat/lib/onDemandTools";
import { ServerMark } from "./ServerMark";

type Mark = { id: string; label: string; origin: McpToolOrigin | null; icon?: LoadedTool["icon"]; note?: ReactNode };

function Marks({ marks }: { marks: Mark[] }) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {marks.map(({ id, label, origin, icon: Icon = Wrench, note }) => (
        <li
          key={id}
          className="flex min-w-0 items-center gap-1.5 rounded-md bg-muted/40 px-2 py-1 text-foreground text-xs leading-4"
        >
          {origin ? (
            <ServerMark logo={origin.logo} site={origin.site} className="size-3.5" />
          ) : (
            <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate">{label}</span>
          {note !== undefined ? <span className="shrink-0 text-muted-foreground tabular-nums">{note}</span> : null}
        </li>
      ))}
    </ul>
  );
}

/** `load_tools`: the tools by name, each with its service's logo. */
export const LoadedToolsView = ({ tools }: { tools: LoadedTool[] }) => (tools.length ? <Marks marks={tools} /> : null);

/** `discover_tools` over more than one service: which, and how many tools each. */
export function FoundSourcesView({ result }: { result: string | undefined }) {
  const sources = foundSources(result, useMcpToolOriginOf());
  if (sources.length < 2) return null;
  return <Marks marks={sources.map(({ id, name, origin, tools }) => ({ id, label: name, origin, note: tools }))} />;
}
