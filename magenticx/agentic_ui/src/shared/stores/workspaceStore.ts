import { create } from "zustand";

import { loadSession } from "@/shared/lib/authStorage";
import type { ComposerQuote } from "@/shared/lib/quote";
import type {
  Agent,
  ConversationDetail,
  ConversationGroup,
  ConversationSummary,
  PendingDeletion,
  ScheduledTask,
  UserPreferences,
  UserProfile,
  UserSkill,
} from "@/shared/lib/types";

/**
 * Workspace store — the shared, cross-view client state for the chat workspace.
 *
 * Holds the data the persistent shell (sidebar/header) AND the route views
 * (ChatView/AutomationsView) both read: auth/user, catalogs (agents/tools/skills),
 * preferences, the conversation lists + the open conversation, and a few
 * shell-level UI flags. View-local state (composer draft, attachments, editing,
 * dictation, voice transition, etc.) deliberately stays in the views.
 *
 * Every setter is **setState-compatible** — it accepts either a value or an
 * updater `(prev) => next`, exactly like React's `Dispatch<SetStateAction<T>>`.
 * That lets the existing hooks (`useInferenceRuns`, session effects, …) and the
 * `create*Handlers` factories be reused verbatim: we only change where the
 * setter comes from, never how they call it. Consumers subscribe with selectors
 * (`useWorkspaceStore(s => s.conversations)`) so updates re-render only readers
 * of that slice.
 */

type SetStateArg<T> = T | ((prev: T) => T);
const resolve = <T>(arg: SetStateArg<T>, prev: T): T =>
  typeof arg === "function" ? (arg as (p: T) => T)(prev) : arg;

type WorkspaceState = {
  // Auth / user
  userId: string | null;
  isLoggedIn: boolean;
  authResolved: boolean;
  /**
   * The session is restored and the workspace may load (plan 45): set right
   * after `restoreSession`, before the catalogs, so a deep-linked
   * conversation's detail loads in parallel with them instead of after
   * `authResolved`. Never set for an account awaiting deletion.
   */
  sessionReady: boolean;
  userProfile: UserProfile | null;
  /** The account awaits deletion (plan 32): the shell shows only the pending screen. */
  pendingDeletion: PendingDeletion | null;
  /** How a re-sign-in for deleting the account ended, until the dialog reads it. */
  accountDeletionReauth: "done" | "failed" | null;

  // Catalogs + preferences
  agents: Agent[];
  myRegistrySkills: UserSkill[];
  userPreferences: UserPreferences | null;
  isSavingPreferences: boolean;

  // Active selection
  selectedAgent: string;
  isPrivateMode: boolean;
  inactiveAgentFallback: Agent | null;
  currentConversation: ConversationDetail | null;
  loadingConversation: boolean;

  // Conversation lists (+ pagination)
  conversations: ConversationSummary[];
  conversationsLoading: boolean;
  /** The user's own groups, in order; null until they are read. */
  conversationGroups: ConversationGroup[] | null;
  /** The user's schedules, the one list every screen shows; null until they are read. */
  scheduledTasks: ScheduledTask[] | null;
  /** The newest read of that list that came in, by the order the reads began; 0 before the first (`scheduleList.ts`). */
  schedulesRead: number;
  /** How far back Recent is loaded, in ms (0: all of it); null before a page has said (`recentRows.ts`). */
  convLoadedTo: number | null;
  convIsLoadingMore: boolean;

  // Misc shared UI
  starterSuggestions: string[];
  /**
   * The composer's draft (plan 45). Here rather than in the shell's state so a
   * keystroke re-renders only what reads it — the input bar — instead of the
   * whole workspace. The shell reads only whether it is empty; handlers read it
   * when they run (`getState().draft`).
   */
  draft: string;
  /** The part of an answer the next message is about; `aside`: it is asked in a side chat. */
  quote: ComposerQuote | null;
  sidebarOpen: boolean;
  activeProfileTab: string;

  // Setters (setState-compatible)
  setUserId: (v: SetStateArg<string | null>) => void;
  /** Clear every per-user slice before switching accounts. */
  resetForAccountSwitch: () => void;
  setIsLoggedIn: (v: SetStateArg<boolean>) => void;
  setAuthResolved: (v: SetStateArg<boolean>) => void;
  setSessionReady: (v: SetStateArg<boolean>) => void;
  setPendingDeletion: (v: SetStateArg<PendingDeletion | null>) => void;
  setAccountDeletionReauth: (v: SetStateArg<"done" | "failed" | null>) => void;
  setUserProfile: (v: SetStateArg<UserProfile | null>) => void;
  setAgents: (v: SetStateArg<Agent[]>) => void;
  setMyRegistrySkills: (v: SetStateArg<UserSkill[]>) => void;
  setUserPreferences: (v: SetStateArg<UserPreferences | null>) => void;
  setIsSavingPreferences: (v: SetStateArg<boolean>) => void;
  setSelectedAgent: (v: SetStateArg<string>) => void;
  setIsPrivateMode: (v: SetStateArg<boolean>) => void;
  setInactiveAgentFallback: (v: SetStateArg<Agent | null>) => void;
  setCurrentConversation: (v: SetStateArg<ConversationDetail | null>) => void;
  setLoadingConversation: (v: SetStateArg<boolean>) => void;
  setConversations: (v: SetStateArg<ConversationSummary[]>) => void;
  setConversationsLoading: (v: SetStateArg<boolean>) => void;
  /** The groups, and with them the conversations of a group that is gone: those are in none. */
  setConversationGroups: (v: SetStateArg<ConversationGroup[] | null>) => void;
  setScheduledTasks: (v: SetStateArg<ScheduledTask[] | null>) => void;
  setConvLoadedTo: (v: SetStateArg<number | null>) => void;
  setConvIsLoadingMore: (v: SetStateArg<boolean>) => void;
  setStarterSuggestions: (v: SetStateArg<string[]>) => void;
  setDraft: (v: SetStateArg<string>) => void;
  setQuote: (quote: ComposerQuote | null) => void;
  setSidebarOpen: (v: SetStateArg<boolean>) => void;
  setActiveProfileTab: (v: SetStateArg<string>) => void;
};

// Self-seed auth/user from the persisted session: userId + profile come from
// localStorage, logged-in stays false until the rehydrate effect confirms the
// session.
const initialSession = typeof window !== "undefined" ? loadSession() : null;

export const useWorkspaceStore = create<WorkspaceState>((set) => ({
  userId: initialSession?.userId ?? null,
  isLoggedIn: false,
  authResolved: false,
  sessionReady: false,
  userProfile: initialSession?.user ?? null,
  pendingDeletion: null,
  accountDeletionReauth: null,

  agents: [],
  myRegistrySkills: [],
  userPreferences: null,
  isSavingPreferences: false,

  selectedAgent: "",
  isPrivateMode: false,
  inactiveAgentFallback: null,
  currentConversation: null,
  loadingConversation: false,

  conversations: [],
  conversationsLoading: false,
  conversationGroups: null,
  scheduledTasks: null,
  schedulesRead: 0,
  convLoadedTo: null,
  convIsLoadingMore: false,

  starterSuggestions: [],
  draft: "",
  quote: null,
  sidebarOpen: false,
  activeProfileTab: "general",

  setUserId: (v) => set((s) => ({ userId: resolve(v, s.userId) })),
  /**
   * Wipe every per-user slice before another account becomes active.
   *
   * The login bootstrap only *replaces* what it fetches (agents, tools, skills,
   * preferences, conversations). Everything else here would otherwise survive a
   * switch and be shown under the new identity — the archived and shared
   * conversation lists most visibly, since they are lazily loaded and would keep
   * the previous account's titles until the user happened to reload them.
   *
   * Auth fields (`userId`, `userProfile`, `isLoggedIn`) are deliberately left
   * alone: the bootstrap sets them, and blanking them here would bounce the
   * router to /login mid-switch.
   */
  resetForAccountSwitch: () =>
    set(() => ({
      pendingDeletion: null,
      accountDeletionReauth: null,
      agents: [],
          myRegistrySkills: [],
      userPreferences: null,
      isSavingPreferences: false,
      selectedAgent: "",
      isPrivateMode: false,
      inactiveAgentFallback: null,
      currentConversation: null,
      loadingConversation: false,
      conversations: [],
      conversationsLoading: false,
      conversationGroups: null,
      scheduledTasks: null,
      schedulesRead: 0,
      convLoadedTo: null,
      convIsLoadingMore: false,
      starterSuggestions: [],
      // Never carry one account's unsent words over to another.
      draft: "",
      quote: null,
    })),

  setIsLoggedIn: (v) => set((s) => ({ isLoggedIn: resolve(v, s.isLoggedIn) })),
  setAuthResolved: (v) => set((s) => ({ authResolved: resolve(v, s.authResolved) })),
  setSessionReady: (v) => set((s) => ({ sessionReady: resolve(v, s.sessionReady) })),
  setPendingDeletion: (v) => set((s) => ({ pendingDeletion: resolve(v, s.pendingDeletion) })),
  setAccountDeletionReauth: (v) =>
    set((s) => ({ accountDeletionReauth: resolve(v, s.accountDeletionReauth) })),
  setUserProfile: (v) => set((s) => ({ userProfile: resolve(v, s.userProfile) })),
  setAgents: (v) => set((s) => ({ agents: resolve(v, s.agents) })),
  setMyRegistrySkills: (v) => set((s) => ({ myRegistrySkills: resolve(v, s.myRegistrySkills) })),
  setUserPreferences: (v) => set((s) => ({ userPreferences: resolve(v, s.userPreferences) })),
  setIsSavingPreferences: (v) =>
    set((s) => ({ isSavingPreferences: resolve(v, s.isSavingPreferences) })),
  setSelectedAgent: (v) => set((s) => ({ selectedAgent: resolve(v, s.selectedAgent) })),
  setIsPrivateMode: (v) => set((s) => ({ isPrivateMode: resolve(v, s.isPrivateMode) })),
  setInactiveAgentFallback: (v) =>
    set((s) => ({ inactiveAgentFallback: resolve(v, s.inactiveAgentFallback) })),
  setCurrentConversation: (v) =>
    set((s) => ({ currentConversation: resolve(v, s.currentConversation) })),
  setLoadingConversation: (v) =>
    set((s) => ({ loadingConversation: resolve(v, s.loadingConversation) })),
  setConversations: (v) => set((s) => ({ conversations: resolve(v, s.conversations) })),
  setConversationsLoading: (v) =>
    set((s) => ({ conversationsLoading: resolve(v, s.conversationsLoading) })),
  setConversationGroups: (v) =>
    set((s) => {
      const conversationGroups = resolve(v, s.conversationGroups);
      const held = conversationGroups && new Set(conversationGroups.map((group) => group.id));
      const isGone = (row: ConversationSummary) => Boolean(held && row.groupId && !held.has(row.groupId));
      if (!s.conversations.some(isGone)) return { conversationGroups };
      return {
        conversationGroups,
        conversations: s.conversations.map((row) => (isGone(row) ? { ...row, groupId: null } : row)),
      };
    }),
  setScheduledTasks: (v) => set((s) => ({ scheduledTasks: resolve(v, s.scheduledTasks) })),
  setConvLoadedTo: (v) => set((s) => ({ convLoadedTo: resolve(v, s.convLoadedTo) })),
  setConvIsLoadingMore: (v) => set((s) => ({ convIsLoadingMore: resolve(v, s.convIsLoadingMore) })),
  setStarterSuggestions: (v) =>
    set((s) => ({ starterSuggestions: resolve(v, s.starterSuggestions) })),
  setDraft: (v) => set((s) => ({ draft: resolve(v, s.draft) })),
  setQuote: (quote) => set({ quote }),
  setSidebarOpen: (v) => set((s) => ({ sidebarOpen: resolve(v, s.sidebarOpen) })),
  setActiveProfileTab: (v) => set((s) => ({ activeProfileTab: resolve(v, s.activeProfileTab) })),
}));

// The workspace-bundle context used to live here. It moved to
// `app/workspaceContext.ts` because it is typed by the bundle, and importing
// that type into `shared/` inverted the one-way `pages → features → shared`
// dependency rule. This store now knows nothing about the bundle.
