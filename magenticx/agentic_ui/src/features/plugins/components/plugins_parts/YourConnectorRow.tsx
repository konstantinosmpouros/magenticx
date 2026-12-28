import type { MotionProps } from "framer-motion";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import type { McpAttention, McpServer } from "@/shared/lib/types";
import { connectorLine } from "@/features/plugins/lib/connectorAccess";
import { serverAttention } from "@/features/plugins/lib/mcpServers";
import { TOUCH_HIT_SM } from "@/features/plugins/lib/styles";
import { cn } from "@/shared/lib/utils";
import { PluginRow, RowEnd } from "./PluginRow";

/** The word on the button of a connector that needs the user (a "plugins" key): what one click there does. */
const actionKey = (server: McpServer, attention: McpAttention) => {
  if (attention === "review") return "needs.actions.review" as const;
  if (attention === "untested") return "needs.actions.test" as const;
  if (attention === "blocked") return "needs.actions.open" as const;
  return server.authType === "oauth" ? ("needs.actions.signIn" as const) : ("needs.actions.addKey" as const);
};

/**
 * One of "Your connectors" (plan 58): the service, and under it how it is let
 * in or what it needs. One that cannot run until the user does something ends
 * in the button that does it; one switched off steps back and says so. The
 * row opens the connector's page, where its switches are.
 */
export function YourConnectorRow({
  server,
  busy,
  onOpen,
  onSettle,
  motionProps,
}: {
  server: McpServer;
  /** Its sign-in or its test is running. */
  busy: boolean;
  onOpen: () => void;
  /** Do the one thing it needs. */
  onSettle: () => void;
  motionProps: MotionProps;
}) {
  const { t } = useTranslation("plugins");
  const line = connectorLine(server);
  const attention = serverAttention(server);
  const action = attention ? t(actionKey(server, attention)) : "";
  return (
    <PluginRow
      tile={<McpServerTile host={server.logoHost} name={server.name} size="lg" />}
      name={server.name}
      line={line.text}
      lineClassName={line.tone}
      dimmed={!server.enabled}
      onOpen={onOpen}
      motionProps={motionProps}
      end={
        attention ? (
          <Button
            type="button"
            variant="outline"
            onClick={onSettle}
            disabled={busy}
            aria-busy={busy || undefined}
            aria-label={`${action}: ${server.name}`}
            className={cn("h-8 rounded-full px-3 text-[13px] font-medium text-foreground", TOUCH_HIT_SM)}
          >
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {action}
          </Button>
        ) : (
          <RowEnd />
        )
      }
    />
  );
}
