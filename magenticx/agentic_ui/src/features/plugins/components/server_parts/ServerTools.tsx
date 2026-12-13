import { InfoCard, ToggleSwitch } from "@/shared/ui/surfaces";
import { cn } from "@/shared/lib/utils";
import { changesData } from "@/features/plugins/lib/mcpServers";
import type { ServerPageModel } from "@/features/plugins/lib/serverPage";

const BADGE = "rounded-full px-1.5 py-px text-[10.5px] font-medium";

/**
 * A server's tools on its page (plan 51). Added: the approved list, each tool
 * with what it does, "Changes data" when the server says it writes (its own
 * claim: approvals never relax on it), and a switch that takes it out of
 * every agent; while a tool change waits for review the list is on hold.
 * Not added yet: the list the server itself gives (seeded by us, never
 * guessed), or its tool names, or a line saying the list comes on adding.
 */
export function ServerTools({
  model,
  onSetToolEnabled,
}: {
  model: ServerPageModel;
  onSetToolEnabled: (toolName: string, on: boolean) => void;
}) {
  const { server, tools, toolNames } = model;
  const change = server?.pendingToolChange ?? null;
  const reviewing = Boolean(change) || server?.health === "changed";
  const disabled = new Set(server?.disabledTools ?? []);
  const on = tools.filter((tool) => !disabled.has(tool.name)).length;

  const description = !server
    ? model.need === "sign_in"
      ? "What the server lists without a sign-in. The exact list is read when you sign in, and you approve it then."
      : "What the server lists today. Adding it approves this set; any later change waits for your review."
    : reviewing
      ? "On hold until you review the change above."
      : "A tool switched off is out of every agent. Each agent's Tools tab picks among the rest.";
  const count = reviewing ? "On hold" : server ? `${on} of ${tools.length} on` : tools.length ? `${tools.length} tools` : null;

  let body;
  if (tools.length) {
    body = (
      <ul
        aria-label={`${model.name} tools`}
        className={cn(
          "divide-y divide-border/50 overflow-hidden rounded-[1.4rem] border border-border/70 bg-card",
          reviewing && "opacity-60",
        )}
      >
        {tools.map((tool) => {
          const enabled = !disabled.has(tool.name);
          return (
            <li key={tool.name} className="flex items-center gap-4 px-4 py-3 transition-colors hover:bg-[hsl(var(--hover-surface))] sm:px-5">
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className={cn("truncate font-mono text-[12.5px] font-semibold", enabled ? "text-foreground" : "text-muted-foreground")}>
                    {tool.name}
                  </span>
                  {changesData(tool) ? (
                    <span className={cn(BADGE, "bg-muted text-muted-foreground ring-1 ring-inset ring-border/60")}>Changes data</span>
                  ) : null}
                  {change?.changed.includes(tool.name) ? (
                    <span className={cn(BADGE, "bg-warning/10 font-semibold text-warning")}>Changed</span>
                  ) : null}
                </div>
                {tool.description ? (
                  <p className="mt-0.5 line-clamp-3 text-[13px] leading-snug text-muted-foreground">{tool.description}</p>
                ) : null}
              </div>
              {server ? (
                <ToggleSwitch
                  size="sm"
                  checked={enabled && !reviewing}
                  disabled={reviewing}
                  onToggle={() => onSetToolEnabled(tool.name, !enabled)}
                  label={`${tool.name} on for agents`}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
    );
  } else if (toolNames.length) {
    body = (
      <ul aria-label={`${model.name} tools`} className="flex flex-wrap gap-1.5">
        {toolNames.map((name) => (
          <li key={name} className="rounded-lg bg-muted px-2 py-1 font-mono text-[12px] text-foreground ring-1 ring-inset ring-border/60">
            {name}
          </li>
        ))}
      </ul>
    );
  } else {
    body = (
      <p className="rounded-[1.4rem] border border-dashed border-border/70 px-5 py-6 text-center text-[13px] text-muted-foreground">
        {server
          ? "No tools yet: test the connection to read them."
          : model.need === "sign_in"
            ? "Its tools are listed once you sign in."
            : "Its tools are listed once you add it."}
      </p>
    );
  }

  return (
    <InfoCard
      title="Tools"
      description={description}
      headerAction={count ? <span className="pt-0.5 text-[13px] tabular-nums text-muted-foreground">{count}</span> : undefined}
      className="[&>div:last-child]:mt-3"
    >
      {body}
    </InfoCard>
  );
}
