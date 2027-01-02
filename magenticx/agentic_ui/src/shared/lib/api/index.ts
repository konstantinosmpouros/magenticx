/**
 * Public API surface for the bridge client.
 *
 * Every call site imports from `@/shared/lib/api` — this barrel is the single
 * entry point, and the domain modules beside it are folder-internal detail.
 * Re-exports are named (never `export *`) so a helper that a domain module has
 * to export for a sibling — `transformInferenceRunEvent`, for one — cannot leak
 * into the app-facing surface by accident.
 *
 * Rule for the modules in this folder: never import from this barrel. Deep-import
 * the sibling leaf (`./paths`, `./inference`) instead, or you build a cycle.
 */

export {
  revokeAllSessions,
  restoreSessionWhenReachable,
  refreshSession,
  logoutSession,
  getAccounts,
  switchAccount,
  logoutAccount,
  logoutAllAccounts,
  beginSignIn,
  getAuthConfig,
  getAccountChoice,
  answerAccountChoice,
  type AccountChoiceAnswer,
  getSignInMethods,
  startSignInLink,
  removeSignInMethod,
  getDeviceSessions,
  signOutDevice,
  secretsStepUpUrl,
} from "./auth";

export {
  setConversationApprovalMode,
  getLastApprovalMode,
  setLastApprovalMode,
  takeBackAllowedTool,
} from "./approvalModes";

export {
  createConversationGroup,
  deleteConversationGroup,
  getConversationGroups,
  orderConversationGroups,
  renameConversationGroup,
  setConversationGroup,
  setWorkflowGroup,
} from "./conversationGroups";

export {
  getAgents,
  getAgentTools,
  setAgentToolApproval,
  setAgentToolApprovals,
  setAgentToolEnabled,
  setAgentToolsEnabled,
  getMyAgents,
  getMyAgentDetail,
  validateMyAgent,
  createMyAgent,
  updateMyAgent,
  deleteMyAgent,
  exportMyAgent,
  importMyAgent,
  renderMyAgentYaml,
  listMyAgentVersions,
  getMyAgentVersion,
  restoreMyAgentVersion,
  startAgentTrial,
  resetAgentTrial,
} from "./agents";

export { getBuiltinTools, getSuggestions } from "./catalog";

export {
  searchCatalogue,
  getCatalogueSkillDetail,
  getPlatformSkills,
  getPlatformSkillDetail,
  getUserAgentSkills,
  enableUserAgentSkill,
  disableUserAgentSkill,
  getMySkills,
  getMySkillDetail,
  addRemoteSkillToPool,
  createCustomSkill,
  removeSkillFromPool,
} from "./skills";

export {
  getMcpServers,
  getConnectorActivity,
  addMcpServer,
  updateMcpServer,
  deleteMcpServer,
  testNewMcpServer,
  testMcpServer,
  getMcpConfig,
  previewMcpConfig,
  applyMcpConfig,
  startMcpOAuth,
} from "./plugins";

export {
  getProviders,
  saveProviderKey,
  testProvider,
  setProviderEnabled,
  removeProvider,
  getProviderModels,
  getAgentModelChoice,
  getEmbeddingModel,
  setEmbeddingModel,
  setAgentModelChoice,
  createCustomServer,
  updateCustomServer,
  setCustomServerModelContext,
  removeCustomServer,
} from "./providers";

export { listAgentMemories, getAgentMemory, deleteAgentMemory } from "./memories";

export { searchWorkspace } from "./search";

export {
  getNotificationSettings,
  markConversationSeen,
  markWorkflowSeen,
  saveNotificationSettings,
} from "./notifications";
export {
  getAutoArchive,
  getUserPreferences,
  updateUserPreferences,
  getUiLanguage,
  saveAutoArchive,
  setUiLanguage,
} from "./preferences";
export { getOnboarding, updateOnboarding } from "./onboarding";

export {
  getUsageSummary,
  getUsageConversations,
  getUsageConversation,
  getUsageAgents,
  getUsageAgent,
} from "./usage";
export type { UsageRange, UsageConversationSort } from "./usage";

export {
  getConversations,
  getArchivedConversations,
  getArchivedMonths,
  getConversationDetail,
  deleteConversation,
  archiveConversation,
  unarchiveConversation,
  getSidebarConversations,
  setConversationPinned,
  setConversationUnread,
  saveConversation,
  reportConversation,
  renameConversation,
  generateConversationTitle,
  fetchRecap,
  closeRecap,
  forkConversation,
  compactConversation,
  undoCompaction,
} from "./conversations";

export {
  shareConversation,
  downloadConversationPdfExport,
  getPdfDiagrams,
  getShareMonths,
  getSharedConversationLinks,
  revokeSharedConversationLink,
  getSharedConversation,
} from "./sharing";

export { likeMessage, dislikeMessage } from "./messages";

export {
  downloadAttachment,
  fetchAttachmentBlob,
  fetchAttachmentGrid,
  fetchAttachmentPreviewBlob,
  fetchAttachmentPreviewPdf,
  fetchAttachmentTextHead,
  fetchAttachmentThumbnail,
  fetchDocxPreviewToken,
  listUserFiles,
} from "./attachments";

export {
  openMessageReadAloud,
  generateReadAloudPreviewAudio,
  transcribeDictation,
  transcribeVoiceTurn,
  speakVoiceText,
  openVoiceSpeaker,
} from "./voice";

export {
  startInference,
  startInferenceOrQueue,
  getActiveInferenceRuns,
  cancelInferenceRun,
  resumeInferenceRun,
  warmMcpSessions,
} from "./inference";
export type { ResumeInferenceRunBody } from "./inference";

export { connectInferenceStream } from "./inference-stream";

export {
  listConversationTasks,
  listTaskBusyConversations,
  cancelAsyncTask,
  resumeAsyncTask,
  deleteQueuedMessage,
  connectConversationChannel,
  connectSidebarChannel,
  connectTaskStream,
} from "./asyncTasks";

export {
  listScheduledTasks,
  createScheduledTask,
  updateScheduledTask,
  deleteScheduledTask,
  runScheduledTask,
  listScheduledTaskRuns,
} from "./tasks";

export { getExportStatus, requestExportToken, exportDownloadUrl } from "./export";
export {
  updateProfileName,
  saveWelcomeInterests,
  uploadAvatar,
  removeAvatar,
  getAccountDeletionStatus,
  requestAccountDeletion,
  cancelAccountDeletion,
  beginReauthentication,
} from "./account";
export { getUiVersion, reportProblem } from "./problems";
export { getAgentCommands } from "./commands";

export {
  listWorkflows,
  getWorkflow,
  getWorkflowCatalog,
  getWorkflowTools,
  createWorkflow,
  saveWorkflowDraft,
  publishWorkflow,
  discardWorkflowChanges,
  saveAgentWorkflow,
  discardAgentWorkflow,
  setWorkflowNotify,
  deleteWorkflow,
  pauseWorkflowSchedule,
  resumeWorkflowSchedule,
  validateWorkflow,
  listWorkflowVersions,
  getWorkflowVersion,
  restoreWorkflowVersion,
  listWorkflowRuns,
  getWorkflowRunDetail,
  startWorkflowRun,
  startWorkflowTestRun,
  getWorkflowTestSnapshot,
  listWorkflowPins,
  setWorkflowPin,
  deleteWorkflowPin,
  deleteWorkflowHeaderSecret,
  putWorkflowHeaderSecret,
  resumeWorkflowRun,
  cancelWorkflowRun,
  streamWorkflowRunEvents,
} from "./workflows";

export { getConversationSources } from "./citations";

export {
  listConversationDocuments,
  getLatestDocument,
  listDocumentVersions,
  getDocumentVersion,
  saveDocumentVersion,
  getDocumentSuggestion,
  putDocumentSuggestion,
  deleteDocumentSuggestion,
  listDocumentComments,
  createDocumentComment,
  updateDocumentComment,
  deleteDocumentComment,
  exportDocument,
} from "./documents";

export { openLivePage, downloadLivePage } from "./livePages";

export { faviconUrl } from "./favicons";
export { remoteImageUrl, saveRemoteImage } from "./remoteImages";
