import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import type { McpServer } from "@/shared/lib/types";
import { Skeleton } from "@/shared/ui/skeleton";
import type { GateRow } from "@/features/agents/lib/approvalGates";
import { gateTabGroups, sourceBusyKey } from "@/features/agents/lib/toolGroups";
import { AskFirstList } from "@/features/agents/components/tools/AskFirstList";

/**
 * The agent page's Approvals tab — "Ask first" for every tool the agent has
 * on — drawn exactly like the builder's (`AskFirstList`): one card per MCP
 * server it uses, then the built-ins. These are the "selected tools" of the
 * Ask for selected tools mode (the agents service's `approval_policy`). Every
 * switch applies at once (`useAgentTools`); the one being saved goes busy.
 */
export function AgentApprovals({
  rows,
  servers = [],
  loading = false,
  togglingKey = null,
  onToggle,
  onSetGroup,
}: {
  rows: GateRow[];
  /** The user's MCP servers (Plugins), for each card's logo and status. */
  servers?: McpServer[];
  loading?: boolean;
  /** The row (its key) or the card (`source:<id>`) being saved. */
  togglingKey?: string | null;
  onToggle: (row: GateRow, on: boolean) => void;
  /** A card's switch: these rows' "ask first" in one request; `busyKey` is `source:<id>`. */
  onSetGroup?: (busyKey: string, rows: GateRow[], on: boolean) => void;
}) {
  const { t } = useTranslation("agents");
  const groups = useMemo(() => gateTabGroups(rows, servers, t), [rows, servers, t]);
  const byKey = useMemo(() => new Map(rows.map((row) => [row.key, row])), [rows]);

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl space-y-2" aria-busy="true" aria-label={t("tools.loading")}>
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-[4.25rem] rounded-2xl" />
        ))}
      </div>
    );
  }

  const changing = (keys: string[], on: boolean) =>
    keys.flatMap((key) => {
      const row = byKey.get(key);
      return row && row.on !== on ? [row] : [];
    });
  // A row's switch is one tool; a card's switch is one batch for the card.
  const setRow = (_groupId: string, keys: string[], on: boolean) => {
    for (const row of changing(keys, on)) onToggle(row, on);
  };
  const setGroup = (groupId: string, keys: string[], on: boolean) => {
    const rows = changing(keys, on);
    if (rows.length) onSetGroup?.(sourceBusyKey(groupId), rows, on);
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <AskFirstList
        servers={groups.servers}
        builtin={groups.builtin}
        onSetRows={setRow}
        onSetGroup={onSetGroup ? setGroup : undefined}
        busyRowKey={togglingKey}
        busyGroupKey={(id) => togglingKey === sourceBusyKey(id)}
        empty={t("approvals.emptyDetail")}
      />
    </div>
  );
}
