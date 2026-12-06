import { useMemo } from "react";
import { useLocation } from "react-router-dom";

import { isArtifactsPath } from "@/features/artifacts/lib/routes";
import { useMcpServerList } from "@/shared/hooks/useMcpServerList";
import { useProviderList } from "@/shared/hooks/useProviderData";
import type { OnboardingLessonId } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/** What the shell already holds that the onboarding feature cannot read itself. */
export type LessonSignalInputs = {
  /** The user has a scheduled task or a workflow (the shell's polled lists). */
  hasAutomation: boolean;
  /** The user has a skill in their pool (loaded at session start). */
  hasSkill: boolean;
};

/**
 * Which Get started lessons the user's own data says are done. Every input is
 * something the app loads anyway — the provider list, the conversation list,
 * the agent catalogue, the automations and workflows, the skill pool and the
 * MCP server list (the chat reads it to name MCP tools) — so detection adds
 * no request and no polling of its own.
 */
export function useLessonSignals({ hasAutomation, hasSkill }: LessonSignalInputs): Partial<
  Record<OnboardingLessonId, boolean>
> {
  const userId = useWorkspaceStore((s) => s.userId);
  const hasConversation = useWorkspaceStore((s) => s.conversations.length > 0);
  const hasCustomAgent = useWorkspaceStore((s) => s.agents.some((agent) => agent.kind === "custom"));
  const providers = useProviderList(userId);
  const mcp = useMcpServerList(userId);
  const { pathname } = useLocation();
  const hasProvider = Boolean(providers.data?.some((provider) => provider.state === "active"));
  const hasMcpServer = Boolean(mcp.data?.servers.length);
  const onArtifacts = isArtifactsPath(pathname);

  return useMemo(
    () => ({
      provider: hasProvider,
      chat: hasConversation,
      agent: hasCustomAgent,
      automation: hasAutomation,
      plugin: hasSkill || hasMcpServer,
      files: onArtifacts,
    }),
    [hasProvider, hasConversation, hasCustomAgent, hasAutomation, hasSkill, hasMcpServer, onArtifacts],
  );
}
