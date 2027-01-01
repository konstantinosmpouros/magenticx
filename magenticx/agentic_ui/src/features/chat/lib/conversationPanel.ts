/**
 * What the conversation's side panel lists, read off the branch on screen: its
 * agents split into the ones that wait for the user, the ones at work and the
 * ones that ended, the files and the live pages on it,
 * and what its answers used (sites, connectors, memory). Pure; nothing here is
 * loaded for the panel, it is the conversation the chat already holds.
 */
import { settledTimeline } from "@/features/inference/settledTimeline";
import { taskAncestry } from "@/features/inference/taskTree";
import type { AsyncTaskTreeState, AttachmentOut, CitationSourceMap, LivePageVersion, MessageOut, RunTimeline, TimelineToolExecution } from "@/shared/lib/types";
import { siteHost } from "@/shared/lib/siteIcons";
import { pageVersions } from "@/features/livepages/lib/pageVersions";

import {
  flattenAgentNodes,
  isAgentSettled,
  taskAgentNodes,
  type AgentMap,
  type AgentMapAnswer,
  type AgentMapNode,
} from "./agentMap";
import { livePageProgress } from "./livePageSteps";
import type { McpToolOriginOf } from "./mcpToolDirectory";
import { buildTaskCardTree } from "./taskTreeAdapter";
import { asToolArgs, parseToolArgs } from "./toolPresentation";
import { stepDone } from "./workSummary";

/** An agent with where it stands: the answer it worked for and who asked it. */
export type PanelAgent = { node: AgentMapNode; answer: AgentMapAnswer; parent: AgentMapNode | null };

/** Every agent of the map: waiting for the user, at work, ended (the latest first). */
export function splitAgents(map: AgentMap): { waiting: PanelAgent[]; running: PanelAgent[]; finished: PanelAgent[] } {
  const waiting: PanelAgent[] = [];
  const running: PanelAgent[] = [];
  const finished: PanelAgent[] = [];
  for (const answer of map.answers) {
    const parentOf = new Map<string, AgentMapNode>();
    const nodes = flattenAgentNodes(answer.nodes);
    for (const node of nodes) node.children.forEach((child) => parentOf.set(child.id, node));
    for (const node of nodes) {
      const agent = { node, answer, parent: parentOf.get(node.id) ?? null };
      if (node.status === "awaiting_approval") waiting.push(agent);
      // No status: its run ended without saying how, so it is not at work.
      else (node.status === null || isAgentSettled(node.status) ? finished : running).push(agent);
    }
  }
  return { waiting, running, finished: finished.reverse() };
}

/**
 * A background agent read off the conversation's tasks alone: one whose answer
 * is on another branch is not on the map, and still opens in the panel.
 */
export function taskAgent(tree: AsyncTaskTreeState, taskId: string): PanelAgent | null {
  const root = taskAncestry(tree, taskId)[0];
  if (!root) return null;
  const answerId = root.spawnedByMessageId ?? root.taskId;
  const nodes = taskAgentNodes(answerId, buildTaskCardTree(tree, [root], Date.now()));
  const answer: AgentMapAnswer = {
    id: answerId,
    number: 0,
    question: "",
    live: false,
    subagentCount: flattenAgentNodes(nodes).length,
    runningCount: 0,
    nodes,
  };
  const { waiting, running, finished } = splitAgents({ answers: [answer], subagentCount: answer.subagentCount, runningCount: 0 });
  return [...waiting, ...running, ...finished].find((agent) => agent.node.taskId === taskId) ?? null;
}

/** How long an agent has worked, in ms: its settled time, or until `now`. */
export function agentElapsedMs(node: AgentMapNode, now: number): number | null {
  if (node.durationMs !== null) return node.durationMs;
  if (node.status === null || isAgentSettled(node.status) || typeof node.startedAt !== "number") return null;
  return Math.max(now - node.startedAt, 0);
}

export type PanelFile = { key: string; attachment: AttachmentOut; message: MessageOut };

/** Where the agent leaves what it made for the user; its other files are its own work. */
const OUTPUT_DIR = "/conversation/output/";

/**
 * The files on the branch, latest first: what the agent made for the user and
 * what the user gave. A file written again by a later answer is one row, its
 * latest version.
 */
export function branchFiles(messages: readonly MessageOut[]): { outputs: PanelFile[]; uploads: PanelFile[] } {
  const outputs = new Map<string, PanelFile>();
  const uploads: PanelFile[] = [];
  for (const message of messages) {
    for (const attachment of (message.attachments ?? []) as AttachmentOut[]) {
      if (attachment.origin === "remote_image") continue;
      if (attachment.origin !== "generated") {
        uploads.push({ key: attachment.id, attachment, message });
        continue;
      }
      if (!attachment.presented && !attachment.sourcePath?.startsWith(OUTPUT_DIR)) continue;
      const key = attachment.sourcePath ?? attachment.name;
      outputs.delete(key);
      outputs.set(key, { key, attachment, message });
    }
  }
  return { outputs: [...outputs.values()].reverse(), uploads: uploads.reverse() };
}

/** One version of a page, and when the answer that made it began. */
export type PanelPageVersion = { version: LivePageVersion; madeAt: Date };
export type PanelPage = {
  folder: string;
  title: string;
  /** Null while its first version is being made. */
  latest: PanelPageVersion | null;
  /** The versions before it, newest first. */
  earlier: PanelPageVersion[];
  /** What the agent does on it right now, as its card says it; null when it is not at work on it. */
  building: string | null;
};

/**
 * The live pages of the branch, one entry per page (its folder) however many
 * versions it has: the one being made first, then the one made or changed last.
 */
export function branchPages(
  messages: readonly MessageOut[],
  live: { messageId: string | null; timeline: RunTimeline | null },
): PanelPage[] {
  const pages = new Map<string, PanelPageVersion[]>();
  for (const message of messages) {
    for (const version of pageVersions([message], live)) {
      const made = (pages.get(version.folder) ?? []).filter((one) => one.version.versionId !== version.versionId);
      pages.delete(version.folder);
      pages.set(version.folder, [...made, { version, madeAt: new Date(message.created_at) }]);
    }
  }
  const found = [...pages].reverse().map(([folder, made]): PanelPage => {
    const [latest, ...earlier] = made.sort((a, b) => b.version.version - a.version.version);
    return { folder, title: latest.version.title, latest, earlier, building: null };
  });
  const atWork = new Map<string, PanelPage>();
  for (const block of live.timeline?.blocks ?? []) {
    if (block.kind !== "live_page" || block.ready) continue;
    const there = found.find((page) => page.folder === block.folder);
    atWork.set(block.folder, {
      folder: block.folder,
      title: block.title || there?.title || "",
      latest: there?.latest ?? null,
      earlier: there?.earlier ?? [],
      building: livePageProgress(block, live.timeline).live,
    });
  }
  return [...[...atWork.values()].reverse(), ...found.filter((page) => !atWork.has(page.folder))];
}

export type UsedSite = { host: string; pages: number };
export type UsedConnector = { name: string; site: string | null; times: number };
export type UsedMemory = { name: string; summary: string };
export type UsedHere = { sites: UsedSite[]; connectors: UsedConnector[]; memories: UsedMemory[] };

const toolsCache = new WeakMap<RunTimeline, TimelineToolExecution[]>();

/** The tool calls of a timeline that went through, its sub-agents' included; read once per timeline. */
function toolsOf(timeline: RunTimeline): TimelineToolExecution[] {
  const cached = toolsCache.get(timeline);
  if (cached) return cached;
  const tools: TimelineToolExecution[] = [];
  for (const block of timeline.blocks) {
    const steps = block.kind === "subagent" ? block.blocks : [block];
    for (const step of steps) if (step.kind === "thinking") tools.push(...step.items.filter(stepDone));
  }
  toolsCache.set(timeline, tools);
  return tools;
}

/** The timelines behind the branch: each answer's (the live one's from its run), then its background tasks'. */
export function branchTimelines(
  messages: readonly MessageOut[],
  live: { messageId: string | null; timeline: RunTimeline | null },
  tasks: readonly RunTimeline[],
): RunTimeline[] {
  const answers = messages.flatMap((message) => {
    if (message.sender !== "ai") return [];
    return [live.timeline && message.id === live.messageId ? live.timeline : settledTimeline(message)];
  });
  return [...answers, ...tasks];
}

/** What the conversation used, each list with its most used first. */
export function usedHere(
  timelines: readonly RunTimeline[],
  sources: CitationSourceMap,
  originOf: McpToolOriginOf | null,
): UsedHere {
  const sites = new Map<string, number>();
  for (const source of sources.values()) {
    const host = siteHost(source.url);
    if (host) sites.set(host, (sites.get(host) ?? 0) + 1);
  }
  const connectors = new Map<string, UsedConnector>();
  const memories = new Map<string, UsedMemory>();
  for (const tool of timelines.flatMap(toolsOf)) {
    if (tool.name === "remember" || tool.name === "forget") {
      const args = asToolArgs(parseToolArgs(tool.argsText));
      const name = typeof args?.name === "string" ? args.name : "";
      memories.delete(name);
      const summary = typeof args?.summary === "string" ? args.summary.trim() : "";
      if (tool.name === "remember" && name) memories.set(name, { name, summary: summary || name });
      continue;
    }
    const origin = originOf?.(tool.name);
    if (!origin) continue;
    const known = connectors.get(origin.serverName);
    if (known) known.times += 1;
    else connectors.set(origin.serverName, { name: origin.serverName, site: origin.site, times: 1 });
  }
  return {
    sites: [...sites].map(([host, pages]) => ({ host, pages })).sort((a, b) => b.pages - a.pages),
    connectors: [...connectors.values()].sort((a, b) => b.times - a.times),
    memories: [...memories.values()].reverse(),
  };
}
