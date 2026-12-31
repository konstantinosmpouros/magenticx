import { useCallback, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { Wrench, type LucideIcon } from "lucide-react";

import { mcpToolOriginOfKey, type McpToolOrigin } from "@/features/chat/lib/mcpToolDirectory";
import { mcpToolName, mcpToolTitle } from "@/features/chat/lib/mcpToolPresentation";
import { humaniseName } from "@/features/chat/lib/toolPresentation";
import { useMcpServerList } from "@/shared/hooks/useMcpServerList";
import { takeBackAllowedTool } from "@/shared/lib/api";
import { isKnownTool, toolIcon, toolLabel } from "@/shared/lib/consts";
import type { ConversationDetail } from "@/shared/lib/types";

/** A tool that no longer asks in the chat, as the Approvals panel shows it. */
export type AllowedTool = {
  key: string;
  title: string;
  icon: LucideIcon;
  /** The connector it belongs to, whose mark takes the icon's place; undefined for our own tools. */
  server?: { logo: string | null; site: string | null };
};

export type AllowedTools = {
  tools: AllowedTool[];
  /** Make it ask again. */
  takeBack: (key: string) => void;
};

/** A tool key in people's words. A connector that is not in the list any more leaves the tool's name alone. */
export const presentAllowedTool = (key: string, origin: McpToolOrigin | null): AllowedTool => {
  if (key.includes("/")) {
    return {
      key,
      icon: Wrench,
      title: origin ? mcpToolTitle(origin.tool, origin.serverName) : mcpToolName(key),
      server: { logo: origin?.logo ?? null, site: origin?.site ?? null },
    };
  }
  return { key, icon: toolIcon(key) ?? Wrench, title: isKnownTool(key) ? toolLabel(key) : humaniseName(key) };
};

/**
 * The tools allowed for the chat in view ("Allow for this chat" on an approval)
 * and taking one back. It leaves the list at once; when that cannot be saved it
 * comes back and the failure is reported.
 */
export function useAllowedTools({
  userId,
  conversation,
  setCurrentConversation,
  onError,
}: {
  userId: string | null;
  conversation: ConversationDetail | null;
  setCurrentConversation: Dispatch<SetStateAction<ConversationDetail | null>>;
  onError: (error: unknown) => void;
}): AllowedTools {
  const { data: servers } = useMcpServerList(userId);
  const conversationId = conversation?.id ?? null;
  const allowed = conversation?.allowedTools;
  // Being taken back, as `conversation key`: a live update that still names one does not bring it back.
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());

  const tools = useMemo(
    () =>
      (allowed ?? [])
        .filter((key) => !leaving.has(`${conversationId} ${key}`))
        .map((key) => presentAllowedTool(key, mcpToolOriginOfKey(key, servers))),
    [allowed, conversationId, leaving, servers],
  );

  const takeBack = useCallback(
    (key: string) => {
      if (!userId || !conversationId) return;
      const mark = `${conversationId} ${key}`;
      setLeaving((marks) => new Set(marks).add(mark));
      takeBackAllowedTool(userId, conversationId, key)
        .then((left) =>
          setCurrentConversation((open) => (open?.id === conversationId ? { ...open, allowedTools: left } : open)),
        )
        .catch(onError)
        .finally(() => setLeaving((marks) => new Set([...marks].filter((held) => held !== mark))));
    },
    [conversationId, onError, setCurrentConversation, userId],
  );

  return { tools, takeBack };
}
