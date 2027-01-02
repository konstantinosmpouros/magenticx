# Frontend architecture (agentic_ui)

`agentic_ui` is organised **feature-first**: code is grouped by *what it does for
the user* (a feature/domain), not by *what kind of file it is*. A feature owns its
components, hooks, and handlers together; only genuinely cross-cutting code lives
in a shared layer.

The organising rule — and the answer to "shared or dedicated?":

> Used by **≥2 features** → it is **shared** (`shared/`). Used by **exactly one**
> feature → it lives **inside that feature** (dedicated). Don't pre-share; promote
> a module to `shared/` the moment a *second* feature imports it, and move it then.

## Directory layout

```text
src/
  main.tsx  App.tsx  error_boundary.tsx   # composition root (routing + providers)
  index.css                  # entry point only — an ordered @import list, no rules
  vite-env.d.ts
  styles/                    # the actual CSS, split by domain
    theme/                                #   design tokens, one file per theme + themes.ts registry (see its README)
    base.css                              #   reset, body, shared transition utils
    voice-transitions.css                 #   the stacked chat/voice body panels
    composer.css  orb.css                 #   the composer's light; the AI orb (shared/ui/orb.tsx) per state
    companion.css                         #   the pet (shared/ui/companion.tsx): voice mode (a way per voice), reply transition + panel headers (compact thinking), Plan + Agent map; maps the pet-motion channels onto its face
    pet-motion.css                        #   the pet stage (shared/ui/pet-stage.tsx): travel wrapper, scene props, the hover orbit
    private-pet.css                       #   a private chat's persona on the greeting pet: eye glances and face modes (§ The private personas)
    private.css                           #   the private chat's always-violet card
    avatar.css                            #   the avatar's space (§ The avatar)
    answer.css                            #   the one gap between the parts of an answer, whatever they are
    agent-map.css  plan.css  subagent.css #   the agent map's tree; the plan checklist; the live border of running work
    cards.css                             #   what moves by itself in the work cards' scenes (command_card/scenes)
    login.css  welcome.css  brand-mark.css  #   the sign-in sky; the first-visit welcome; the soft-node mark
    motion.css                            #   Radix panels' open / close, mirrors shared/lib/motion/panels.ts
    pickers.css  premium-surface.css      #   the pickers' surface tokens; menus opened from the Settings panel
    skeleton.css  toast.css  markdown.css  scrollbars.css  misc.css
    agent-map-flow.css  agent-builder-flow.css  workflow-flow.css  #   the React Flow canvases; imported by their lazy chunks, not index.css

  app/                       # the persistent workspace shell (App.tsx's layout route)
    WorkspaceShell.tsx       #   sidebar, search, profile/dialog modals, the <Outlet/> slot; the welcome tour
    WelcomeOverlay.tsx       #   the first-visit story, above the routes (App.tsx)
    routeLoaders.ts          #   one lazy loader per page + the idle prefetch (§ Code splitting and delivery)
    useChatWorkspace.tsx     #   builds the workspace bundle once per render
    workspaceContext.ts      #   the route views' accessor for that bundle (a React context)
    useIncognitoCard.ts      #   the chat card's private look
    locales/                 #   the `app` catalogue; every feature and shared/ has one too (§ Interface language)

  pages/                     # one file per route — composes a feature, wires routing
    ChatView.tsx             #   "/" and "/c/:id"
    AutomationsView.tsx      #   "/automations" (?agent= / ?template= open the New schedule panel)
    ScheduleView.tsx         #   "/schedules/:id": a schedule until a run has a chat, then that chat
    LegacyTasksRedirect.tsx  #   "/tasks" → "/automations", query kept (one release)
    AgentsView.tsx           #   "/agents…" — layout over the chat; the agents pages render in its outlet
    WorkflowBuilderView.tsx  #   "/workflows/new", "/workflows/:workflowId/edit"
    WorkflowView.tsx         #   "/workflows/:workflowId", "/workflows/:workflowId/runs/:runId"
    ArtifactsView.tsx        #   "/artifacts" — every file of the user's, across conversations (plan 44)
    PluginsView.tsx          #   "/plugins", "/plugins/mcp/:serverId", "/plugins/skill/:skillId" — two tabs, connectors and skills (plans 39, 51, 58)
    Login.tsx  SharedConvPage.tsx
    TermsAndConditions.tsx  PrivacyPolicy.tsx  CookiePolicy.tsx  DeleteAccount.tsx
    NotFound.tsx  ErrorPage.tsx

  features/                  # one folder per feature; owns components/ hooks/ handlers/
    agents/        # the Agents section: gallery, agent page (Overview/Tools/Skills/Approvals/
                   #   Memory/History), the builder; pages/ (AgentsGallery, AgentPage,
                   #   AgentBuilderPage), hooks (useAgentTools, useMemories, …), lib/;
                   #   detail/AgentSkills (which installed skills the agent uses, one switch
                   #   each, on the shell's skill library via AgentsPageContext.skills, plus
                   #   the platform skills read-only); detail/ToolList (Tools) and
                   #   detail/AgentApprovals (Approvals) draw the builder's own cards from
                   #   components/tools/ (ToolGroupList, ToolsFilter, AskFirstList; data in
                   #   lib/toolGroups), so the builder and the agent page look the same
    chat/          # conversation rendering + chat handlers/hooks + sidebar
      components/  #   ChatBody, ChatMessage, ChatInputBar (+ GreetingPet: the new chat's pet, § The pet's scenes;
                   #   private_pet_parts/*: a private chat's persona disguises, § The private personas), ChatHeader, ChatSidebar
                   #   (the rail; its lists are SidebarHistory: SidebarSection and SidebarGroupSection (the user's
                   #   groups), SidebarRows (virtualized when long), ConversationRow, SidebarWorkflowRow,
                   #   SidebarScheduleRow, SidebarRowParts (what a chat's and a schedule's row share),
                   #   MoveToGroupMenu, GroupNameField),
                   #   conversation_panel/* (the side panel's tabs; ScheduleTab and SchedulePanelEntry, which
                   #   opens the panel by itself, only in a schedule's chats),
                   #   AgentRunTimeline, ApprovalCard, HitlInputTakeover, ComposerTaskNotices,
                   #   ComposerFooter (the row under the composer: ComposerAgent at the left; RunSettingsPicker and
                   #   ContextMeter's ring at the right; words give way to icons by the chat's own width, a container
                   #   query in styles/composer.css; none in voice mode. ChatDisclaimer shows on the new chat
                   #   and in voice mode, not inside a conversation),
                   #   ComposerPlusMenu (the composer's "+" menu; its rows are data, lib/composerMenu.ts, the
                   #   connectors among them: hooks/useConnectorSwitches),
                   #   message_parts/* (incl. the async-task parts: TaskTreeCards,
                   #   TaskRefBlockView, TaskSettledMarker, TaskNoticeRow, MessageTaskTree,
                   #   TaskStopButton; AnswerSourcesPanel),
                   #   approval_parts/* — the pieces of ApprovalCard, the one approval card
                   #   (view model lib/approvalActions.ts): HitlInputTakeover puts it in the
                   #   composer's slot for the chat's run, message_parts/TaskApprovals inline
                   #   in a sub-agent task (naming the sub-agent that asks). ApprovalActionParts —
                   #   the tool tile (its tone says how far the call reaches; an MCP tool's
                   #   tile shows its server's logo or site icon, found by
                   #   lib/mcpToolDirectory.ts via hooks/useMcpToolOrigins), the ask as one
                   #   sentence, the facts line, ApprovalAsker (a sub-agent's name and task
                   #   above the ask); ApprovalDetailPanel — the flush panel the call
                   #   opens (code with line numbers, diff, a black terminal, Markdown, pages,
                   #   fields; lines wrap, long ones cut behind "Show all"); ApprovalBatchRow —
                   #   one row of several with ✕ / ✓; ApprovalReasonField — the optional
                   #   deny reason, always in view, never a step (no key in it sends);
                   #   ApprovalReceipt — the one line after (neutral "Decision sent" when a
                   #   task's card mounts again after its decision went out)
      lib/         #   pure helpers, e.g. taskTreeAdapter (task tree → sub-agent cards),
                   #   sources (the citation source registry: durable + events + live,
                   #   plan 42), citationText (markers → [1] + "Sources:" for Copy),
                   #   answerSources (an answer's sources: pointed-at first, then More),
                   #   canvasOpener (the context ChatView provides so ArtifactCard's tile can open a
                   #   presented `.md` in the canvas; absent on a share, so no canvas there —
                   #   the user bubble's CanvasEditChip, plan 44 Phase 4.3, opens through it too),
                   #   workedRow (the answer's "Worked for …" rows: which blocks share one, their
                   #   time), cotTitle + workSummary (what a row says), stepGroups (its rows),
                   #   artifactRuns (consecutive presented files → one wrapping row of tiles),
                   #   thumbnailContext (the chat body's ThumbnailStore for the artifact tiles;
                   #   ChatBody provides it, null on a share),
                   #   recentRows + sidebarSections (what the sidebar shows where, and how far back it is loaded),
                   #   remoteImageSaver (the context ChatView provides so an answer's remote
                   #   images are saved on it, see § Images in an answer's Markdown)
      hooks/       #   useChatEffects, useActiveRunBranchSnap, useConversationRail,
                   #   useScreenSync (level with the user's other screens; useLiveSidebar: the list, live),
                   #   useSidebarDrag (chats, workflows and groups dragged with the mouse),
                   #   useChatSideDock (who holds the slot beside the chat), useOpenSchedule (whose run made it),
                   #   useKeyboardShortcuts, useTaskClock, useWorkingAnswer, useConversationSources,
                   #   useAnswerSources
      handlers/    #   conversations, groups, messages, shortcuts, ui
    inference/     # the AG-UI run engine: agui, timeline, inference, hitl(+context),
                   #   useInferenceRuns, useRunTimeline, inferenceErrors, index (barrel),
                   #   runTiming (the fold's working time, less waits on the user),
                   #   settledTimeline (a settled answer's fold, shared by its row and its group's);
                   #   async sub-agent tasks (plan 41): taskTree (the conversation-level
                   #   tree fold), useBackgroundTasks (tree + conversation channel + task
                   #   streams + composer queue), backgroundTasks-context
    automations/   # the Automations page (plan 38) and a schedule wherever it shows: SchedulePage,
                   #   ScheduleRuns + ScheduleControls (its page and the side panel's tab),
                   #   ScheduleDialogs (edit, delete: mounted once by the shell), hooks/useScheduleActions,
                   #   hooks/useScheduleRuns, lib/scheduleList (the one list, in the store, kept by
                   #   the live frames), lib/scheduleMenu; AutomationsPage, automations_parts/*
                   #   (AutomationRow — the list + row anatomy both tabs share; ScheduleRow,
                   #   WorkflowRow, WorkflowsArea; RowStatusChip, RunStrip,
                   #   RowActionSheet; ScheduleDialog — the New / Edit schedule panel,
                   #   a centred dialog, a bottom sheet on a phone; ScheduleForm — its four steps;
                   #   ScheduleTimingStep — the Repeats choice, summary, cron link;
                   #   ApprovalRadioList; AutomationToolbar; TemplateSection,
                   #   TemplateCard, EmptyState, NoMatch, ErrorState), hooks/useAutomations,
                   #   hooks/useScheduleTiming (Timing state → interval / cron / runAt),
                   #   lib/ (kinds registry, rows — each row's chip and meta line, timing —
                   #   the Repeats options and their mapping onto the stored kinds, filters,
                   #   templates, task status, runStrip, routes, styles)
    workflows/     # the workflow builder and run view (flow: docs/flows/workflows.md): pages/
                   #   (WorkflowStartPage), components/ (WorkflowViewPage; builder/ — the builder's
                   #   workspace, builder_parts/*, step_wizard_parts/*; workflow_parts/* — the node card
                   #   and edge both canvases draw; workflow_view_parts/* — a run's graph, timeline and
                   #   details; workflow_start_parts/*), hooks (useWorkflowDraft, useDraftAutosave,
                   #   useWorkflowRun, useTestRun, …), lib/ (runReducer, layout, nodeCard, routes,
                   #   starterTemplates, …) and lib/builder/ (draft, validate, templates, schemaForm, …)
    settings/      # ProfilePanel (ChatGPT-taxonomy settings modal on the premium dark
                   #   shell), EditProfileDialog, ShortcutsPanel + HelpPanel (dedicated
                   #   modals, not settings tabs), profile_parts/* (General/Personalization
                   #   (+CustomInstructionsDialog)/Voice/Usage/Security/Providers/DataControls/Account
                   #   real tabs + ComingSoon stubs), LanguageDialog, useSettingsPanels, useUsageSummary,
                   #   preferences handler; lib/settingsTabs (legacy tab ids; `skills`, `mcp`,
                   #   `plugins` open that tab of /plugins instead of the panel)
    plugins/       # the Plugins page (plans 39, 51, 58): PluginsPage (one header line — title,
                   #   SearchField, AddMenu — or a PluginsBreadcrumb on an inner page; the
                   #   dialogs and the remove confirmation), PluginsList (the two KindTabs and
                   #   the open one: ConnectorsList or SkillsList, each "Your …" over Browse),
                   #   ConnectorPage (server_parts/*: ConnectorHero, PageChip, ConnectorIncluded,
                   #   ConnectorTools — a switch per tool — AccessChoice, ConnectorAside, AsideRows),
                   #   SkillPage (skills_parts/*: SkillHero, SkillInside, SkillAside, SkillAgents),
                   #   plugins_parts/* (KindTabs, ListSection, PluginRow + RowGrid, YourConnectorRow,
                   #   SkillTile, SearchField, AddMenu, ConnectorsLater, NothingMatches,
                   #   PluginsBreadcrumb), skills_parts/* also (SkillBuilder, SkillFilesViewer,
                   #   SkillFileContent), mcp_parts/*
                   #   (McpServerDialog, NewServerForm, ConnectDialog, ConnectKeyModal, McpServerForm (Edit),
                   #   McpSecretField, McpKeyLink, McpTestResult, McpToolChangeBanner,
                   #   McpDuplicateNotice, McpServersStates, McpJsonPanel, McpJsonView,
                   #   McpJsonEditor, McpJsonReview; McpServerTile, McpStatusDot and
                   #   shared/lib/mcpStatus live in shared/: the agent builder's Tools tab
                   #   shows connectors too); hooks (useSkillLibrary — the shell's one skill
                   #   library, wrapping useSkills; usePluginsMcp — the page's one MCP state:
                   #   useMcpServers (TanStack query, optimistic on/off and per-tool switches
                   #   with rollback + toast), useMcpCatalogueAdd, useMcpOAuthConnect, the open
                   #   dialog; useBrowseState (tab, section, search, page in the URL);
                   #   useSkillSections; useCatalogueSearch; useSkillPage; useFitPageSize; useMcpServerForm;
                   #   useMcpConfigJson; useRowMotion; useFillAvailableHeight), lib/ (routes:
                   #   PLUGINS_PATH, MCP_SERVER_ROUTE, SKILL_ROUTE, `?section=`, legacyRedirect;
                   #   tabs; groups (sections, POPULAR_CONNECTORS); browse — the two tabs, what is
                   #   yours, URL params, sections, paging; builtInSkills; skillMakers — whose logo a
                   #   skill shows; skillPage; serverPage; skillLibrary;
                   #   mcpServers — counts, attention, optimistic patch; connectorAccess; mcpJson)
    sharing/       # SharePanel + share handler
    reporting/     # ReportPanel + report handler
    search/        # SearchPanel + search handler
    avatar/        # the 3D character voice mode can show (see The avatar): AvatarSpace, AvatarStage,
                   #   avatar_parts/*, lib/engine/* (three.js, no React), pictures/*
    voice/         # VoiceModeBody (the pet) and VoiceAvatarBody (the avatar), VoiceFaceSwitch + useChatVoiceMode + useVoiceAgentSession (voice mode runs the agent: lib/voiceTurns) + useVoiceLevel + voice handler
    attachments/   # AttachmentPreviewPanel + attachment_preview_parts/* + attachment handler
    artifacts/     # the Artifacts page (plan 44): ArtifactsPage (title + Grid / List, pinned toolbar,
                   #   date-grouped files), artifacts_parts/* (ArtifactList — the virtualized grid / list;
                   #   ArtifactCard, ArtifactRow (previews from shared/ui file-thumbnail + file-page-snippet),
                   #   ArtifactActions (a row's Open / Download + the ⋯ menu), ArtifactsToolbar,
                   #   SegmentedToggle (Grid / List), ArtifactsStates),
                   #   hooks (useUserFiles — keyset pages of GET /v1/attachments/files;
                   #   useArtifactActions — preview/download through features/attachments' panel +
                   #   ImageLightbox, which always fetches the full file; useArtifactsView — Grid /
                   #   List, remembered, grid by default;
                   #   useLoadMoreSentinel), lib/ (routes: ARTIFACTS_PATH; fileFilters — origin
                   #   (Attached / Made by agent) and type filters and labels, date groups, ages;
                   #   fileView — one file's display fields (SVGs get no thumbnail)); the page's
                   #   ThumbnailStore is shared/hooks/useThumbnailStore;
                   #   a click only previews; a generated `.md`'s canvas (`/c/:id?doc=`) and the chat
                   #   at the file's message (`/c/:id?message=`, chat/hooks/useMessageDeepLink) are in ⋯
    canvas/        # the document canvas (plan 44, Phases 4.1–4.6 + v2): CanvasDock (docks the
                   #   canvas, or a live page, beside the chat at ~55%, resizable; covers the chat full screen, on a
                   #   phone and below a 760px card), DocumentCanvas (the panel, its own chunk —
                   #   documentCanvasModule, warmed while idle, never suspending — so
                   #   Plate and the diff stay out of the main chunk; one session per document,
                   #   keyed by path), canvas_parts/* (CanvasHeader: the ▾ document switcher,
                   #   the save status (nothing once saved), Export, full screen, close;
                   #   CanvasExportPanel (version picker, Word / PDF / Markdown rows, Copy as Markdown, unsaved note); CanvasDocumentView, the Plate
                   #   editor — editable at the latest version, read-only at an earlier one;
                   #   CanvasDocBar (≡, Find, undo / redo, the resolved / detached comments button, the Editing / Suggesting / Viewing menu; marks the agent writing here); CanvasToolbar, the floating pill
                   #   toolbar adapted from Plate's registry (block tools, icon-only: Aa▾, table,
                   #   checklist, quote, ⋯ More (lists, code block, block actions), comment, and a
                   #   filled Ask agent (selection or the caret's block); on touch with a selection
                   #   the marks + link replace the block tools; keeps the selection on touch, rises
                   #   above a phone's keyboard);
                   #   CanvasFormatControls (the controls the pill and the selection bar share:
                   #   text style, the four marks, checklist, list menu + ListMenuItems, link);
                   #   CanvasSelectionMenu (the desktop's floating selection bar, icon-only,
                   #   `@platejs/floating` like Plate's registry floating-toolbar: comment, Ask
                   #   agent (the orb) | Aa▾ B I S code | list▾ link; Comment alone while reading).
                   #   Canvas icons are Phosphor regular (`react-icons/pi`, imported one by one); CanvasCaretOrb (the app's
                   #   orb at the caret's line after an idle wait: Ask agent for that block);
                   #   CanvasComments (the comment threads as cards under their margin marks
                   #   (CanvasCommentMarkers): replies, resolve / reopen, edit / delete, detached,
                   #   Resolved (n), "Agent is working on this…"); CanvasCommentForm (the composer,
                   #   with the "@agent" suggestion and the token tinted); CanvasAgentMention (the
                   #   agent's orb avatar, the token in shown bodies); CanvasCommentButton (the pill's comment icon, and on touch a
                   #   Comment bar while reading); CanvasAskPanel (CanvasAskCard: the compact
                   #   "Ask the agent to change this…" input with the presets as chips, shared by
                   #   the bar, the orb and the pill's popover); CanvasTablePicker (the size grid); CanvasBlockMenu
                   #   (the ⋮⋮ handle + block menu: Delete / Duplicate / Move / Turn into, also the
                   #   lower half of the pill's ⋯ menu);
                   #   CanvasTableElement (a table + its floating row / column / delete toolbar);
                   #   CanvasSaveStatus (+ CanvasAgentEditingStatus while Ask agent's run goes);
                   #   CanvasUnsavedDialog (Save / Discard / Cancel; Save and send / Cancel
                   #   before Ask agent; Save and export / Export the saved version / Cancel);
                   #   CanvasHistory (side panel, a sheet on a phone: read / compare / restore;
                   #   opened from the byline's version chip); CanvasCompareView (the
                   #   word-level diff); CanvasConflictDialog (the 409); CanvasOutline, CanvasFindBar,
                   #   CanvasBlockFrame (heading folds, the block handle, the selected-block tint,
                   #   a suggested added / removed block or line break);
                   #   CanvasSuggestionBar (Suggesting mode — the user's edits as suggestions:
                   #   "N suggestions", Accept all / Reject all, the ✓ / ✕ pill per suggestion);
                   #   CanvasSuggestionLeaf (suggested inserted / deleted / formatted words),
                   #   CanvasByline, CanvasStates (skeleton, error +
                   #   Retry, 404 → the file's preview, the earlier-version, "agent saved vN" and
                   #   stale-suggestions banners)), hooks (useCanvasDocument — the documents reads
                   #   through TanStack Query; useCanvasEditing — the save controller and the
                   #   suggestion saver of the open document (one Save: a version, then the set),
                   #   the editor's source text, the reload-or-banner rule for a newer version
                   #   (pending suggestions carried onto it, or set aside as stale);
                   #   useCanvasVersionText; useCanvasRoute — `?doc=<path>` in the URL;
                   #   useKeyboardInset — the on-screen keyboard's overlap, from visualViewport;
                   #   useSelectedPassage — the passage Ask agent would act on;
                   #   useCaretOrb — where the orb at the caret shows (idle, focused, no selection);
                   #   useCanvasComments — the threads, optimistic with rollback, refresh at run end;
                   #   useRequestedThread — the thread a chat card asked the canvas to open;
                   #   useCanvasExport — one export at a time, download + toast;
                   #   useCanvasSuggestions — the pending suggestion set read on open: drawn,
                   #   rebased onto the latest, stale, or cleared), lib/
                   #   (saveController — saved only on the user's Save, single flight, base version, 409 → conflict;
                   #   markdown — the markdown ⇄ Plate value pipeline, no MDX, plus normalizeMarkdown;
                   #   documentDiff — jsdiff lines refined to words; suggestions — around Plate's
                   #   @platejs/suggestion (live tracking in editorKit): the two texts a value
                   #   stands for (all rejected / all accepted), a saved set drawn word by word,
                   #   the list, accept / reject on the editor, the jsdiff rebase; suggestionSaver —
                   #   PUT / DELETE of the set, single flight, a moved base saved again; modeStorage —
                   #   the remembered mode (localStorage); editorCommands — quote, link
                   #   and the link URL rule; blockCommands — the target blocks (block selection or
                   #   the text selection's), delete / duplicate / move / turn into, table insert
                   #   and the table toolbar's actions; editorDelete — Backspace / Delete across
                   #   tables, rules, images, code; pasteCleanup — Word / web HTML cleaned before
                   #   Plate reads it; selectionMemory — the selection a toolbar tap remembers and
                   #   puts back; toolbarControls — the controls' shared look and press handlers;
                   #   askAgent — the passage (text, heading path; a whole block's for the orb),
                   #   the presets and the `canvasEdit` request; caretOrb — the caret line's
                   #   height, the block's noun; askHighlight — the passage's tint (CSS Custom
                   #   Highlight API); commentAnchors — quote + context capture and finding it
                   #   again (detached when gone); commentHighlight — the threads' passages
                   #   painted with the Custom Highlight API; agentMention — `@agent` as a word,
                   #   the instruction without it, the suggestion's query / completion; agentWriting —
                   #   the run's edit_file / write_file on the open document, from the live timeline;
                   #   pendingThread — chat card → open a thread (like pendingShine);
                   #   commentAgentContext; shortcuts; queryKeys; editorKit (with Plate's BlockSelection
                   #   and SuggestionPlugin, plus Enter in a heading as a suggested line break),
                   #   canvasView, outline, find, documentTitle, dates, bylineContext, canvasFile)
    livepages/     # live pages (docs/flows/live-pages.md): the small websites an agent makes. Not
                   #   "pages/", which are the routes. LivePagePreview (the page in small on its
                   #   card), LivePagePanel (in the canvas's place, `?page=<versionId>`),
                   #   page_parts/* (LivePageHeader, LivePageFiles, LivePageTrouble, the bar over a page
                   #   whose code broke, and under it LivePageAskBar, the ask bar: pick a part of the
                   #   page or right click it (LivePageAskMenu), write in one line (LivePageAskLine);
                   #   while its answer waits for the user the pill leads
                   #   to the card in the chat; its looks are canvas/lib/askPill); hooks: useLivePageAddress (the
                   #   one address per version, in memory only), useLivePageRoute, usePageMessages
                   #   ("Send to chat"), useFrameMessage (the one way a frame is heard: its own window
                   #   and a zod schema), usePageAsk (a request from its send to the end of its answer;
                   #   its new version opens by itself), usePageWhere (where the user is in the page,
                   #   300 ms at most), usePreviewSlot, useLivePageDownload, useConversationPages;
                   #   lib: livePagesContext (from ChatView around the chat body only, so a share and
                   #   the agent map have no page and no actions), pageVersions, pageFiles, pageError, pageFrame (what is
                   #   told to a frame), pageAsk (`pageAsk` and its quote, drawn by chat's PageAskQuote),
                   #   previewSlots (3 small pages at once)
    auth/          # useSessionEffects + auth handler (Login page stays in pages/); LoginSky,
                   #   NightSky, SignInButton + lib/signInOptions (a button per identity provider),
                   #   AccountMenu + useAccountSwitching;
                   #   welcome/* — the first-visit story (plan 49, § The first-visit welcome),
                   #   hooks/useWelcomeTeam + usePetFlight, lib/welcome (copy, interests, team)
                   #   + lib/themeTransition (the View Transition theme switch)
    onboarding/    # the pet-led tours: GuidedTour (the one engine), TourLayer (welcome),
                   #   LessonTour + GetStartedCard (+ getstarted_parts/), hooks/useTourTarget,
                   #   useOnboarding, useLessonRun, useLessonSignals; lib/tourSteps, lessons,
                   #   progress, tourGeometry
    catalog/       # agents handler (agent/tool discovery)

  shared/                    # cross-cutting, feature-agnostic (imports NOTHING from features)
    ui/                      # design system — shadcn base + ai-elements + react_bits + shadcn-io
                             #   (ai-elements/inline-citation: the citation pill + card, plan 42;
                             #   site-icon: a source's favicon from our own origin;
                             #   plate/: the canvas editor's node components, from Plate's
                             #   shadcn registry; SectionBoundary: a section's error boundary;
                             #   pet-stage + pet-props: the box a pet plays its scenes in, see
                             #   § The pet's scenes; file-thumbnail + file-page-snippet: a stored
                             #   file's lazy preview — an image's bridge thumbnail, a text file's
                             #   first lines — for the Artifacts page and the chat's artifact tiles;
                             #   panel/: the one side-panel pattern, see § Shared vs dedicated)
    lib/                     # api, http, schemas, types, consts, i18n, motion, utils + persistence
                             #   (authStorage, uiStateStorage, cookieConsentStorage), shortcuts,
                             #   schedule + workflowSchedule (schedule wording / preview shared
                             #   by Automations → Schedules and the workflow builder),
                             #   utils.summarizeDescription + consts.TOOL_CATEGORY_LABELS (a tool's
                             #   one-line summary and category name: the agent's Tools / Approvals
                             #   tabs and the Plugins server cards),
                             #   citations + remarkCitations + citations-context (inline
                             #   citation markers, the remark plugin, the sources context),
                             #   siteIcons (favicon host + failed-host memo), thumbnailStore (the
                             #   bounded preview queue: at most 3 fetches from GET /v1/attachments/
                             #   thumbnail, a WebP per file and size or a text file's first 2 KB,
                             #   object URLs revoked with the view), pageSnippet (a text head as a
                             #   heading + lines), fileKind (a file's type, icon, colour and preview
                             #   kind — `fileTypeOf` mirrors the bridge's rules), canvasDocuments
                             #   (which files are canvas documents: `sourcePath ?? "/conversation/
                             #   output/" + name`, `.md` only; the `?doc=` URL; a document's
                             #   title), livePages (the `?page=` URL, a page's address and text limit),
                             #   connectors (which servers are connectors), logoLook (how a
                             #   server's logo sits on its tile), pet-motion/ (the pet's
                             #   scenes engine, see § The pet's scenes)
    stores/                  # workspaceStore (Zustand); welcomeStore (the first-visit welcome's phase, plan 49);
                             #   providerBlockStore (a provider refusal the composer shows, plan 47)
    hooks/                   # use-mobile, use-toast (framework-generic), useDebouncedValue, useSessionUserId,
                             #   usePlatformSkills (Plugins → Skills, and an agent's Skills tab),
                             #   useResizablePanel (a dockable right-hand panel's width: the agent
                             #   builder's inspector and the document canvas), useTouchMenuTrigger
                             #   (a finger opens a Radix menu on the tap's click: the chat sidebar,
                             #   the Artifacts page's touch menu), usePetStage
                             #   (brings a pet stage to life: scenes, hover, sleep),
                             #   useAttachmentObjectUrl (a stored attachment's bytes as an
                             #   object URL: ArtifactCard's lightbox, MarkdownImage), useMessageImages,
                             #   useThumbnailStore (one view's ThumbnailStore: the Artifacts page's,
                             #   a chat body's) + useLazyThumbnail (IntersectionObserver on the
                             #   store's scroll box, 320px margin), useProviderData, useMcpServerList,
                             #   useStepUp, useFormatters, useUiLanguage, useVirtualList, usePageEntrance, …
```

## Layering rules

1. **Dependency direction is one-way:** `app/pages → features → shared`.
   `shared/` never imports from `features/`; features never import from `app/`
   or `pages/`. `app/` and `pages/` are the composition layer: the shell renders
   `ChatView`, and the route views read the shell's bundle through
   `app/workspaceContext`.
2. **`shared/` is feature-agnostic.** If you want to import a feature's type into
   `shared/`, either the type belongs in `shared/` or the dependency is inverted.
3. **Pages are thin** — compose a feature and wire routing. No `fetch`, no business
   logic. The shell's own wiring lives in `app/`, not in a page.
4. **Colocation + promote-on-second-use.** One consumer = dedicated (lives in the
   feature); a second consumer = move it to `shared/`.
5. **`@/` is the only alias**, mapped to `src/` (vite + tsconfig). Imports read
   `@/features/<f>/…` and `@/shared/…`. Prefer absolute `@/` imports over deep
   relative chains.
6. **Barrels are for outside consumers; inside a folder, deep-import the leaf.**
   `shared/lib/{api,types,consts}` are folders whose `index.ts` re-exports the
   domain modules, so all ~110 importing files keep a single stable import path.
   A module *within* one of those folders must import its sibling directly
   (`from "./agents"`), never `from "."` — a barrel self-import is a real cycle.
   Same rule across folders: `types/preferences.ts` reaches into
   `consts/personalization` (a leaf), not the `consts` barrel, so `types` and
   `consts` never form a cycle.

## Shared vs dedicated (the current verdict)

- **Shared** (`shared/`): the design system (`shared/ui`), the data-contract +
  transport layer (`shared/lib`: `api`/`http`/`schemas`/`types`), utils/consts,
  persistence, the stores, and the hooks more than one feature uses. Where one
  feature shows another's surface it imports that component rather than a copy: the
  chat's message renderer on a share and in the agent builder's Try it, its tool step
  views in a workflow run, the attachment preview on Artifacts and Plugins, the
  canvas beside the chat, a live page on its card, the avatar in voice mode.
- **Dedicated**: everything else under a `features/<feature>/` folder is used by exactly
  that feature. This is what makes "what does `/automations` own?" answerable — it's
  `features/automations/`, nothing else.
- **Settings-style surfaces** (`shared/ui/surfaces.tsx`: `InfoCard`, `SoftPanel`,
  `ToggleSwitch`, `DangerButton`; `shared/ui/coming-soon.tsx`) serve Settings, the Agents pages and Plugins.
- **Letter sizes.** 13px in the sidebar and the conversation panel, 14px (line 1.6) in
  messages and the composer; under 768px messages and the composer's field are 16px (a
  smaller field makes iOS zoom in). Markdown headings scale with them (`styles/markdown.css`).
- **One panel pattern** ("Option A", the Profile / Settings dialog's look; plan 50 §3.3):
  every panel is built from `shared/ui/panel/` — `PanelHeader`, `PanelBody`,
  `PanelSection`, `Group`, `Row`, and the containers
  `DockedPanel`, `CenterPanel`, `BottomSheet`, plus `Wizard` + `Stepper`. Class names
  (`INPUT`, `SMALL_BUTTON`, `ICON_BUTTON`, `BTN_*`, `PANEL_SCRIM`) are in
  `shared/lib/consts/panel.ts`.
  1. **Container.** Docked right, 420px, full height, `border-l border-border/60`,
     `bg-card` (`DockedPanel`, not modal); an editor is a `CenterPanel` (680px, as tall
     as its content up to 80vh, 9vh from the top, light scrim, Radix Dialog for focus and
     Escape). On a phone both become sheets: `DockedPanel` full screen, `CenterPanel` the
     `BottomSheet` (up to 90%, drag handle, drag down to close). Transform-only motion,
     a fade under reduced motion. Both render in place: the caller's box is `relative`.
  2. **Header.** 15px semibold title, one `text-xs` muted line, ghost close; a sub-view
     adds a back arrow. No icon tile, eyebrow or gradient.
  3. **Sections.** The `InfoCard` title (16px), an optional one-line description and one
     small action (`SMALL_BUTTON`); 24px apart. Tabs only past about five sections; a
     long editor is a `Wizard` instead: a stepper under the title (✓ once passed, a red
     dot on a step with issues, every step clickable; dots + the current label on a
     phone), Back · "Step n of m" · Next → Done, every step kept mounted.
  4. **Rows.** A `SoftPanel` `Group` split by `divide-border/40`; a `Row` has a 13.5px
     title and an xs description left, the control right; a text field or picker goes
     full width under its title (`stack`). A list item opens inline in the same group.
  5. **Controls.** Only the app's own: `ChoiceSelect`, `ToggleSwitch`, `Segmented`,
     `Checkbox` (inside an opened row), `INPUT`, `SMALL_BUTTON`. Theme tokens only.
- **Code views** (`shared/ui/code-view.tsx`: `CodeView`, a read-only tokenized
  block with line numbers; `shared/ui/copy-button.tsx`) moved out of the agent
  builder once the Plugins page's `mcp.json` view used them too (plan 46).
- **Workflow mini graph** (`shared/ui/workflow-mini-graph.tsx`: `WorkflowMiniGraph`,
  layout `shared/lib/workflowMiniGraph.ts`, step-kind icons and tile
  `shared/lib/workflowKinds.ts`) moved out of `features/workflows` once the chat
  drew workflows too (plan 50 R10). The start page's template cards show it; the chat's
  card takes only the order of the steps from its layout (`features/chat/lib/workflowBoard.ts`).
- **Work cards and agent-command modes** (plan 06 P0). Live page, Research, Deep
  research and Workflow are one card in the chat
  (`features/chat/components/message_parts/command_card/`), 440 px wide, that changes in
  place from the work to its result and keeps its size. Each has a look of its own: a
  browser window (Live page), a sheet of paper (Research), a book (Deep research), a
  board (Workflow). They share the parts, not the layout. `CommandCard.tsx` is the surface,
  the buttons and the measured room for a scene; `CommandCardParts.tsx` what stands in
  more than one of them (`CommandCardFace`, `CommandCardHead`, `CommandCardStop`, the time,
  a notice, `CommandCardEnded`: the one row of a card nothing came of). **A card that opens
  something** is pressed whole: `press` on the surface lays one real button under the
  content, buttons inside stay siblings over it, and what looks like its button
  (`CommandCardCue`) is a picture, hidden from a screen reader, so nothing is nested.
  What is drawn in a card is its **scene** (`scenes/`: `PageScene`, `ResearchScene`,
  `DeepResearchScene`, `WorkflowScene`), decoration: everything it shows is also said in
  words. The face of a working card is Orbi (`shared/ui/companion.tsx`), in the artwork
  of the user's theme; over, it is one gold symbol on a dark tile for all four. **Motion:** the surface watches whether it is on screen
  (`cardMotion.ts`); off screen, or with reduced motion, `useCardTransition` lands every
  change at once, `.card-loop` animations (`styles/cards.css`) and Orbi stop, and the clock
  does not tick. Only transform and opacity move, each loop on an element of its own, so a
  ten-minute research costs about 1% of the main thread. Its composer mode is one hook for every agent command
  (`features/chat/hooks/useAgentCommandMode.ts` over the turn rules in
  `features/chat/lib/agentCommandTurns.ts`;
  `useResearchMode` (Research, Deep research) is its config; `useComposerCommandModes` keeps one mode on at a
  time and feeds `ChatInputBar`'s `commandModes`). It stays in `features/chat`:
  only the chat uses it. Deep Research's card (plan 06 P2) is
  `message_parts/ResearchCard.tsx`, which chooses `research_card/ResearchPaper` or
  `ResearchBook`, with `ResearchDetails` and `ResearchParts`; its view rules are `features/chat/lib/researchView.ts`,
  its ticking time `features/chat/hooks/useResearchElapsed.ts`. A live page's card is
  `message_parts/LivePageCard.tsx` (its steps in `features/chat/lib/livePageSteps.ts`, the
  drawing of the page in `features/chat/lib/pageSketch.ts`). A schedule's is
  `message_parts/ScheduleCard.tsx` with `ScheduleCardParts.tsx` (its words in
  `features/chat/lib/scheduleFace.ts`, the call while it is written in
  `features/chat/lib/scheduleCall.ts`; docs/flows/scheduled-tasks.md). The research card reads
  its place in the conversation through `ResearchRunsContext`
  (`features/chat/lib/researchContext.ts`, provided by `useChatWorkspace` like
  `WorkflowBuildsContext`). Its plan rows use AI Elements `Task`, adapted in
  `shared/ui/ai-elements/task.tsx`.
- **Sign-in popups** (`shared/hooks/useStepUp.ts`, `shared/lib/popupAuth.ts`):
  the fresh sign-in before a secret write and a connector's OAuth
  sign-in; shared with plan 47's provider keys.
- **One tab bar.** Every tab row uses `shared/ui/underline-tabs.tsx`
  (`UnderlineTabs`): quiet text tabs on a hairline, a `tablist` with arrow / Home /
  End keys, an optional count and dot per tab, and an underline that slides to the
  chosen tab (a `layoutId` scoped per bar with `useId`; instant under reduced
  motion). Value pickers inside a form stay on `shared/ui/segmented.tsx`.
- **Other selection is shown in place.** Segmented controls, chips and sidebar
  highlights mark the chosen item with `shared/ui/selected-indicator.tsx`: the
  fill fades in on the chosen item and never slides from the previous one.
- **No browser-default form controls.** Dates, times and date-times use
  `shared/ui/date-picker.tsx`, `time-picker.tsx` and `date-time-picker.tsx` (the
  shadcn `calendar.tsx` on `react-day-picker`, our hour/minute columns, a shared
  `picker-trigger.tsx`); ticks use `checkbox.tsx` (Radix) or `ToggleSwitch` for an
  on/off setting; suggestions use `autocomplete-input.tsx` (Popover + cmdk, free
  typing kept); numbers use `number-field.tsx` (− / + steppers, native spinners
  hidden). Values keep the native formats (`"YYYY-MM-DD"`, `"HH:MM"`,
  `"YYYY-MM-DDTHH:MM"`), so payloads never change. **A popover takes its host
  panel's palette:** it paints with the `picker-*` colour variables
  (`styles/pickers.css`, defaulting to the popover tokens), and a host with its own
  surface passes `surface={…}` (`PickerSurface`), which sets them inline on the
  portalled popover — the Share card does this with `features/sharing/lib/consts.ts`.
- **Keyboard focus** uses the `focus-ring` class (`styles/misc.css`: no outline, a 2px ring in the brand
  colour, keyboard focus only); add `focus-visible:ring-inset` or a ring offset on top where needed.
- **Touch targets** are invisible: on a phone a control keeps its desktop size and spacing, and the
  `touch-hit` class (`styles/misc.css`) adds a centred `::after` hit area of at least 44×44px on coarse
  pointers only. `Button` carries it in its base, as does `SidebarMenuAction`; in a tight row,
  `[--touch-hit-w:Npx]` narrows the area to the button plus its gap so neighbours never overlap.
  Never grow the visible box (`size-11`, `min-h-11`) to reach 44px.

## Inline citations (plan 42)

The answer's `[src:ID]` markers become citation pills. The pieces sit on both
sides of the `shared/` boundary, so the dependency direction holds:

| Piece | File | Role |
| --- | --- | --- |
| Marker grammar | `shared/lib/citations.ts` | The marker regex (anything shaped `[src:…]`, wider than the ids on purpose), id parsing that keeps only contract ids (`^[0-9a-f]{6,8}$`) so a marker naming none — e.g. a UUID the model copied from a tool result — is dropped like an unknown id, never shown raw; hostname, `hideUnclosedCitationMarker` (streaming), code-aware `replaceCitationMarkers` |
| Remark plugin | `shared/lib/remarkCitations.ts` | Marker → `mx-citation` element with `data-ids`; skips code, math, HTML, link text |
| Components | `shared/ui/ai-elements/inline-citation.tsx` | AI Elements' `InlineCitation` family on our `HoverCard`; `SourceCitation` resolves ids, drops unknown ones, renders nothing when none is known |
| Sources context | `shared/lib/citations-context.ts` | `CitationSourcesContext` (a `Map<id, CitationSource>`), read by the pill; empty outside a provider |
| Contract + API | `shared/lib/schemas.ts` (`CitationSourceSchema`, `ConversationSourcesSchema`), `types/citations.ts`, `api/citations.ts` (`getConversationSources`) | http(s) URLs only, capped text; a bad entry is dropped, never the list |
| Run fold | `features/inference/timeline.ts` | `SOURCES` events (top-level or in `SUBAGENT_EVENT`) → `RunTimeline.sources`; `collectRunSources(events)` reads a log without folding it |
| Registry | `features/chat/lib/sources.ts` + `hooks/useConversationSources.ts` | Durable list (TanStack Query; a share's frozen `sources` instead) + settled messages' events + background-task timelines + the live run; reloads when a run ends or a task notification arrives |
| Copy | `features/chat/lib/citationText.ts` | Markers → `[1]`, `[2]` by first appearance + a `Sources:` list; used by `ChatMessage`, `answerGroupText` and a sub-agent card's copy |
| Search step chips | `features/chat/components/message_parts/SourceCards.tsx` | A tool step whose `SOURCES` event names pages (`TimelineToolExecution.sources`, attached by `tool_call_id`) shows them as compact chips (`aria-label="Sources"` list): the site icon + the page title (truncated) or its host, the whole chip a safe link, full title + host in its tooltip — for any search tool. Its `TOOL_CALL_RESULT` arrives empty: the page contents never reach the browser |
| Site icon | `shared/ui/site-icon.tsx` + `shared/lib/siteIcons.ts` + `api/favicons.ts` (`faviconUrl`) + `shared/hooks/useSessionUserId.ts` | A 14–16px favicon from **our own origin only** (`GET /api/v1/favicons/{user_id}?host=…`, the bridge fetches and caches it; lazy, async, no referrer, decorative). User id from the workspace store (signed in, not pending deletion); no user (public share page) or a load error → the site's initial on a muted tile (drawn by CSS, so it never joins copied text). Failed hosts are remembered for the session. Used by the chips, the citation pill, the pill's card and the Sources panel |
| Answer Sources panel | `features/chat/lib/answerSources.ts` + `hooks/useAnswerSources.ts` + `message_parts/AnswerSourcesPanel.tsx` (its list is `message_parts/SourcesList.tsx`, shared with Deep research's Sources tab, which adds only the report's citation number on a cited row) | "Sources" in an answer's More menu (`AIActionBar`, only when it has any) opens a right Sheet for the whole answer group: first the sources its members' `[src:…]` markers point at (first appearance, resolved via the registry, unknown ids dropped), no heading; then "More" — the rest of the union of the members' `SOURCES` events (+ the bar message's timeline), 8 shown, "N more" reveals the others. http(s) only, no repeats by id or URL |

The renderers opt in: `Response citations` (agent answers: `ContentBlockView`,
an AI `MessageContent`) and `MarkdownRenderer citations` (off by default, so an
attachment preview or a person's text is never rewritten). The provider sits in
`app/WorkspaceShell` (from `useChatWorkspace`) and on `pages/SharedConvPage`.

## Images in an answer's Markdown

A remote `![alt](https://…)` in an answer's own text is saved on the answer
once and shown from the conversation after that (the bridge side:
[agui-protocol § Images in an answer's Markdown](agui-protocol.md)). Two
contexts carry it across the `shared/` boundary, so `shared/ui` never imports
the chat:

| Piece | File | Role |
| --- | --- | --- |
| Renderer | `shared/ui/markdown-image.tsx` (`MarkdownImage`) | The `img` of `Response` and `MarkdownRenderer`. In an answer's text: a saved attachment for the URL → its blob (`useAttachmentObjectUrl`), no other request; none yet on a stored, finished answer → a fixed skeleton frame and `save(url)`, then the saved image, or the link chip when there is none; while the answer streams → displayed through `GET /remote-images` and saved once it is stored (the displayed picture stays until the saved copy replaces it). Outside (a thought, a tool's output, a preview, a share) → displayed through the bridge only. The remote URL never goes in an `<img>` |
| Answer context | `shared/lib/messageImages.ts` (`MessageImagesContext`, `remoteImageKey`) + `shared/hooks/useMessageImages.ts`, type `MessageImages` in `types/attachments.ts` | One answer: user, conversation, its stored id (null while optimistic or in flight), whether it streams, its saved `remote_image` attachments keyed by `URL.href` of `sourceUrl`, `save(url)`, `load(attachment)` |
| Provider | `features/chat/components/message_parts/MessageImagesProvider.tsx` + `hooks/useMessageImagesValue.ts` | Wraps each top-level content block (`ContentBlockView`, given the block's `message` and `BlockRenderContext.isStreaming` by `TimelineSequence`) — so a folded answer group's members each get their own message, and thoughts / tools / sub-agent transcripts get none |
| Conversation saver | `features/chat/lib/remoteImageSaver.ts` (`RemoteImageSaverContext`, `withMessageAttachment`) + `hooks/useConversationRemoteImages.ts` | Built in `app/useChatWorkspace`, provided by `pages/ChatView`. One request per (user, conversation, message, URL) for the session, shared by every render, remount and copy; a "no image" answer (404 / 422) is kept, a transient failure (429, network) forgotten so a later mount may retry. A saved row is put into the open conversation's messages (`setConversationMessages`), so the answer finds it on its next render; the detail cache is dropped on leave as for any change. A share page and the agent builder's Try it panel provide none |
| API + contract | `shared/lib/api/remoteImages.ts` (`saveRemoteImage`, `remoteImageUrl`) | `POST /remote-images/{user}/messages/{conv}/{msg}` `{url}` with CSRF; the reply goes through `WireObjectSchema` + `transformAttachment` and counts only as an `origin: "remote_image"` row with a blob and `sourceUrl`; 404 / 422 → null, anything else throws |
| Transform | `shared/lib/consts/transforms/message.ts` (`transformAttachment`) | Whitelists `origin` (`upload` / `generated` / `remote_image`, anything else `upload`) and carries `sourceUrl` (`sourceUrl ?? source_url`) |
| Not a file | `message_parts/MessageAttachments.tsx` | Leaves `remote_image` rows out of the message's file stack (as it does `generated` ones); `ArtifactCard` and `findCanvasFile` read `generated` rows only; the Artifacts page's listing comes from the bridge, which leaves them out |

## The workspace shell

`App.tsx` mounts
`app/WorkspaceShell` as a layout route around `/`, `/c/:id`, `/automations`,
`/schedules/:id`, `/agents…`, `/workflows/…`, `/artifacts` and `/plugins`, so the shell never unmounts while the URL picks the view in its
`<Outlet/>`. The workspace bundle reaches the views through a React context
(`app/workspaceContext.ts`), not a store slice — the file's header explains why.

There is no handler aggregator: the shell imports each handler from the feature
that owns it, so the dependency direction is visible at the import site. Only
`features/inference` has an `index.ts` barrel; other features are imported by path.

## The Plugins page (plans 39 and 51)

`/plugins` is the catalogue of what agents can use and your library of it: what
you add there, each agent then picks from on its own page. Skills and MCP
servers left Settings for it; plan 51 merged them into one catalogue.

| Piece | File | Role |
| --- | --- | --- |
| Routes | `pages/PluginsView.tsx`, `features/plugins/lib/routes.ts`, `App.tsx` | `/plugins` is the list, one tab at a time (Connectors, or `?kind=skill`); `?section=` is one open list (`yours`, `popular` or a category). `?view=create` is the skill builder, `/plugins/mcp/:serverId` one connector's page (a catalogue id or `r-<slug>`), `/plugins/skill/:skillId` one skill's page (one of yours by name; a catalogue skill not added yet with `?source=<sourceId>`, one that ships with the app with `?source=built-in`). An inner page's Back steps back (or replaces with the list when opened from a link; history state `pluginsFrom`), and its breadcrumb names the tab. `pluginsPath(kind, section?)` builds the links. `legacyRedirect` rewrites older links in place: `?tab=installed` (the bridge's sign-in returns still use it), `?tab=mcp`, `?tab=skills` and `?show=installed` → `section=yours`, `?kind=mcp` and `?kind=connector` dropped, `?view=catalogue` → the skills. Hands the page the shell's skill library and the per-agent skill assignments, and the deep agents from the workspace store |
| The list | `PluginsList`, `ConnectorsList`, `SkillsList`, `plugins_parts/*`, `hooks/{useBrowseState,useSkillSections}.ts`, `lib/{browse,groups}.ts` | One header line: Plugins, the search ("Search plugins"; behind an icon on a phone) and **Add ▾** (Connector by URL, New skill, Edit as JSON). Under it two tabs, **Connectors · Skills**; while searching each shows its count, and Connectors shows how many need the user. Each tab has **Your connectors** / **Your skills** on top and **Browse** under it by category; what the user has is never again in Browse. A section shows six rows (three on a phone) and **See all N** opens its full list, with the tab's name as the way back. A row (`PluginRow`) is a logo, a name and one line: for a connector of the user's, how it is let in ("maria@example.com · Read only", "Your key", "No sign-in needed", "Added by you · host"), that it is off, or what it needs with the button that settles it, and those come first; the switches are on the page a row opens. Connectors come whole, so their lists are not paged; the skill catalogue is read from the bridge, twelve a section, and its full lists and searches are paged to fit the screen (`useFitPageSize`). Logos everywhere are `McpServerTile`, which reads from the icon's own pixels how it sits (`shared/lib/logoLook.ts`): a finished app icon fills the tile, a bare mark sits on a quiet one, a black mark turns white on a dark theme, and the rest keep the white plate |
| A skill's page | `SkillPage`, `skills_parts/{SkillHero,SkillInside,SkillAside,SkillAgents}`, `hooks/useSkillPage.ts`, `lib/skillPage.ts` | The connector page's frame for a skill: `SkillHero` (tile, name, its upstream or "Custom", chips Skill · folder · Verified or Only you; **Add skill** before it is added, a ⋯ menu with Download SKILL.md and Remove), Overview and "When the agent uses it", What's inside (SKILL.md rendered without its frontmatter and folding, then `SkillFilesViewer`), and the aside: Details (Enabled on N of M agents, source, pinned commit, licence, size), Agents (`SkillAgents`: "Enabled on N of M agents", a switch per deep agent on the same assignment calls as the agent's Skills tab — optimistic, rolled back with a toast — five to a page with a ‹ 1 / 4 › pager and a search icon in the card's header, the enabled first), Security and Remove (confirmed). `useSkillPage` finds the skill in your list by name (its detail through the shell's cache) or in the catalogue by `?source=` (read-only; opening never adds). No new backend: there is no update or edit call for a skill, so neither is offered |
| A connector's page | `ConnectorPage`, `server_parts/*`, `lib/{serverPage,connectorAccess}.ts` | One page for every connector, the user's or not yet: `ConnectorHero` (logo, name, how it stands; Connect or Add, else its way in when that is missing, the switch for every chat and a ⋯ menu: Test connection, another account, the key, Edit, Use the catalogue version, Disconnect or Remove), the tool-change banner, what it includes, `ConnectorTools` and `ConnectorAside` (account and access or key, where it connects, what keeps it safe, the way out). Before it is added, the tools are the list the server itself gives without a sign-in (`toolsPreview`, migration 0078), else its tool names; once added, each approved tool has a switch that takes it out of every agent (`disabledTools`, sent whole per write, serialized per connector, rolled back on failure), on hold while a tool change waits. Tools are grouped by what they do (reads, changes, always asks) |
| Skill library | `features/plugins/hooks/useSkillLibrary.ts` → `useSkills.ts` | One instance in `app/useChatWorkspace`: the pool (Plugins → Your skills) and the per-agent assignments (an agent's Skills tab, through `AgentsPageContext.skills`), so a change on one shows on the other |
| Connectors' data (plans 46, 58) | `shared/lib/api/plugins.ts` (`getMcpServers`, `addMcpServer`, `updateMcpServer`, `deleteMcpServer`, `testNewMcpServer`, `testMcpServer`, `getMcpConfig`, `previewMcpConfig`, `applyMcpConfig`, `startMcpOAuth`), `McpServersResponseWireSchema`, `hooks/usePluginsMcp.ts` | The user's own registry: catalogue vendor servers and their own servers, every one added by the user (no server is built in) — the flow end to end is [mcp-servers.md](../flows/mcp-servers.md). **Add → Connector by URL** (`McpServerDialog` → `NewServerForm`) asks for the URL; leaving the field runs a credential-less check whose `authHint` picks Sign in / API key / None ("Detected"; the user's choice wins), the name defaults to the host, a key field shows only for an API-key server, a custom header and "Searches the web" sit under Advanced; a sign-in server is added and its OAuth popup opens in the same click. A catalogue server's key goes through `ConnectKeyModal`; Edit keeps `McpServerForm`. On/off and the tool switches are optimistic, rolled back with a toast. Secrets are write-only (`McpSecretField`: "Saved · ends in abcd · last used …" only inside the fresh-sign-in window). Logos come through our icon proxy (`McpServerTile`), never a third-party favicon service. The step-up notice is the shared `shared/ui/step-up-notice.tsx` (Settings → Providers shows it too) |
| mcp.json | `McpJsonPanel`, `McpJsonView`, `McpJsonEditor`, `McpJsonReview`, `features/plugins/hooks/useMcpConfigJson.ts`, `features/plugins/lib/mcpJson.ts` | **Add → Edit as JSON** opens the universal `mcp.json` in a dialog (a bottom sheet on a phone; closing it drops a draft): a file window, read-only and highlighted (`shared/ui/code-view.tsx`), with Copy (`shared/ui/copy-button.tsx`), Download and Edit in its title bar, the Variables as chips; **Edit JSON** → **Review changes** (the bridge's per-server review, per-line errors, write-only fields for missing `${VARIABLE}`s) → **Apply** |
| Fresh sign-in (step-up) | `shared/hooks/useStepUp.ts`, `shared/lib/popupAuth.ts`, `secretsStepUpUrl` in `shared/lib/api/auth.ts`, `public/step-up-done.html` + `.js`, `public/mcp-oauth-done.html` + `.js`, `public/popup-done.css` | A secret write that answers `403 step_up_required` opens the Microsoft re-authentication (`/api/v1/auth/oidc/login?reauth=true&purpose=secrets&popup=1`) in a popup and retries once on its answer. The popup's last page is a static file (the CSP allows no inline script) that posts `{type: "magenticx:step-up", ok}` to `window.opener` **and** on `BroadcastChannel("magenticx:popup")`, because `Cross-Origin-Opener-Policy: same-origin` severs the opener after the trip to Microsoft — so there is no "popup closed" polling; the wait ends on the answer, Cancel or a 5-minute timeout. Popups blocked → the whole page goes to the sign-in and comes back to `/plugins?tab=installed&reauth=done\|failed` (rewritten to `section=yours`). A connector's OAuth popup ends the same way on `mcp-oauth-done.html` (full-page fallback: `?tab=installed&oauth=done\|failed`). Shared with plan 47 |
| Agent side | `AgentToolRow.serverInstalled` (`null` for built-ins and from an older bridge), `serverId`, `serverKind`, `features/agents/components/detail/ToolList.tsx`, `AgentSkills.tsx` | A connector the agent's definition lists loads even when the user has not added it (Q6): its card says "not in your Plugins, this agent lists it"; the Tools tabs link to the Connectors tab, the Skills tab to the skills. Every connector is one card in one section, its tools on for the agent until switched off here, Ask first on — an ordinary switch (a server's Trusted flag plays no part in approvals). A tool switched off on the server's page is not offered at all |
| Old links | `features/settings/lib/settingsTabs.ts` (`PLUGINS_KIND_FOR_SETTINGS_TAB`), `useSettingsPanels` | Opening Settings on `skills`, `mcp` or `plugins` (a link, `/skills`, a stored id) navigates to that tab of `/plugins`; the shell hands in `openPluginsPage` |

Connectors and skills are the same compact rows (`PluginRow`), two a line on a
wide screen, one on a phone. Removing a skill, or a connector (its keys, OAuth sign-in and per-agent
choices go with it), is confirmed with the shared `ConfirmDialog`. An inner page
replaces the title and tabs with a breadcrumb whose last crumb is the page's
`h1`. The builder keeps the shared `InfoCard` chrome (`shared/ui/surfaces.tsx`).
The body is a Radix `ScrollArea` because `SkillBuilder` sizes itself to the room
left in the nearest Radix viewport.

## Model providers and per-user keys (plan 47)

Every model runs on the user's own key (the flow end to end:
[keys-and-providers.md](../flows/keys-and-providers.md)). The bridge speaks
camelCase on this edge, so the Zod schemas are the app shapes.

| Piece | File | Role |
| --- | --- | --- |
| Contracts + calls | `shared/lib/schemas.ts` (`ProviderSchema`, `ProviderModelSchema`, `AgentModelChoiceSchema`, `ProviderBlockDetailSchema`, `EFFORT_LEVELS`), `shared/lib/types/providers.ts`, `shared/lib/api/providers.ts` | `getProviders`, `saveProviderKey`, `testProvider`, `setProviderEnabled`, `removeProvider`, `getProviderModels` (the picker list), `getAgentModelChoice` / `setAgentModelChoice` (per-slot models, `{slots}` or `{all}`) |
| Shared queries | `shared/hooks/useProviderData.ts` | One TanStack query each: `useProviderList`, `useProviderModels`, `useAgentModelChoice`, `useModelSpecStatus`; `useInvalidateProviderData` refetches all three after a provider write |
| Words and chips | `shared/lib/providers.ts`, `shared/ui/status-chip.tsx` | State chips (Not set up · Saved, not tested · Validated 3 Dec · Active · Off · Key rejected), `specStatus` / `slotStatus` / `agentModelStatus` ("Needs OpenAI · off", "· key rejected", "Choose a model to use this agent" for a platform agent on an off default), `providerBlockFrom` + `describeProviderBlock` (409/428 refusals), `speechCapability` (voice, dictation and read-aloud need OpenAI active) |
| Settings → Providers | `features/settings/components/profile_parts/ProvidersTab.tsx`, `ProviderRow.tsx`, `ProviderKeyForm.tsx`, `CustomServerDialog.tsx`, `CustomServerModels.tsx`, `features/settings/hooks/useProviders.ts`, `useCustomServers.ts`, `useBusyIds.ts`, `useProviderListCache.ts`, `features/settings/lib/providerRows.ts` | Nav item `providers` ("Providers", icon `Cable`) after Security (`ProfileSidebar` `NAV_ITEMS`; `PROVIDERS_TAB` in `shared/lib/consts/settings-events.ts`). Two cards only — Model providers and Custom servers. A row per provider (logo from `shared/ui/provider-logo.tsx`) with only the actions its state allows; the write-only key form `ProviderKeyForm` (component state, cleared on submit; Anthropic's adds an optional Workspace ID; a refused key shows the provider's own message); `useBusyIds` lets one write per row run at a time, and `useProviderListCache` writes the bridge's answer into the cached list before the refetch; Save and Remove run through `useStepUp` (popup first when the window is known closed: a saved key without its hint); on/off optimistic; the broken banner. No embedding-model section: the search model lives in Personalization (below) |
| Settings → Personalization → Memory | `profile_parts/PersonalizationTab.tsx`, `SearchModelRow.tsx`, `features/settings/hooks/useEmbeddingModel.ts`, `features/settings/lib/searchModel.ts` | Agent memory, Reference chat history and the **Search model** row (each agent's memories are on its page). The status line under the row shows only when there is something to know (indexing, paused, no option); it is hidden once everything is indexed. The row is the shared `ModelPicker` (menus portal with `menuClassName="dark"`, the Settings shell being dark) fed by `GET /v1/providers/{uid}/embedding-model`; a pick goes through `ConfirmDialog` before `PUT`. The query key `embeddingModelKey` lives in `shared/hooks/useProviderData.ts`, so `useInvalidateProviderData` refreshes it after any provider change. Reference chat history uses `PrefToggleRow`'s `disabledReason` (aria-disabled, focusable, tooltip) without a search model |
| The picker rule | `shared/ui/model-picker.tsx` | Popover + Command, grouped by provider, context window / reasoning per model (an embedding model: "1,536 dimensions"), "Same as above" or "Default" entries, the empty state "Turn on a provider to choose a model" linking to Settings, and the chip on a saved spec that is no longer offered. Used by the builder's `ModelSelect` (`useAgentCatalogs(userId)` reads `useProviderModels`), the agent page, a workflow LLM step's header (`LlmModelPicker`; the canvas card shows `NodeModelStatus`) and the Personalization Search model row |
| Agent page | `features/agents/components/detail/AgentModelSection.tsx`, `features/agents/hooks/useAgentModelSlots.ts`, `components/gallery/AgentModelChip.tsx` | The Overview's Model section for every agent: a picker per slot, "Use one model for all", "Back to default", the blocked callout; the header and the gallery card wear the chip |
| Composer and Try it | `features/chat/hooks/useComposerProviderGate.ts` (called once in `app/useChatWorkspace.tsx`, so the shortcuts and the retry / edit handlers share it), `features/chat/lib/runBlockContext.ts` (`RunBlockContext`: the hint for Try again and the edit's Send deep in the message list), `shared/ui/provider-block-banner.tsx` (`ProviderBlockBanner`, one `block` prop: the copy, every provider it names — their marks fanned like playing cards, at most four then "+N" — and `action`, the hint a disabled control shows), `shared/stores/providerBlockStore.ts`, `reportProviderBlock` in `features/inference/inferenceErrors.ts`, `shared/lib/speech-context.ts`, `features/agents/lib/modelAvailability.ts` | Blocked before sending (the agent's `runnable`, or a draft's models for Try it) or after a refusal the send handlers report: the banner "OpenAI is off. Turn it on or pick another model" with Providers and the agent's model choice. Everything that starts a run is then `aria-disabled` with the hint ("Turn on OpenAI in Settings → Providers") as its tooltip: Send and Enter (typing stays allowed), dictation and Alt+J, voice mode and Alt+M, Try again, and an edit's Send and Enter — for a new chat and for a past conversation of that agent alike; the workspace handlers refuse too. Dictation, voice mode and read-aloud are also `aria-disabled` with their reason when OpenAI is not active. The run settings' effort levels are the main model's `effortLevels` / `defaultEffort` (`useAgentEffort`), hidden without known levels |
| Opening Settings from a feature | `shared/lib/consts/settings-events.ts`, `app/WorkspaceShell.tsx` | `requestOpenSettings(tab)` raises `mx:open-settings`; the shell opens the panel (features may not import the shell) |
| Links to the app's own pages in an answer | `shared/lib/appLinks.ts`, `shared/lib/remarkAppLinks.ts`, `shared/ui/ai-elements/response.tsx`, `pages/SettingsLink.tsx` | The agent links the page it sends the user to (`[Connectors](/plugins)`). Streamdown blocks every link without a domain, so the ones on `appLinks.ts`'s closed list become an element of their own before that step and open in the app, through the leave guard. `/settings/<section>` raises `requestOpenSettings`, which opens the panel over the chat; opened on its own (a new tab, the phone's browser) the route goes to `/` and opens it there. A new page of the app goes on the list, and in the agents' `platform_prompt.py`. The agent links the user's conversations too (`/c/<id>`, the id from its tools). A page of the documentation (`/docs/…`) opens in a new tab. A link still being written shows its text alone (`remarkUnfinishedLinks.ts`): the placeholder Streamdown closes it with would read "[blocked]". Every written address still goes through the hardening |
| A link to a prepared chat | `features/chat/hooks/usePreparedChat.ts` | `/?agent=<name>&prompt=<text>` opens a new chat with the agent chosen and the message written. It only fills the composer: a link can come from anyone, so nothing is ever sent by itself. The parameters go once used, and survive a sign-in (`returnTo.ts`) |

## Code splitting and delivery (plan 45)

The first download carries only the chat. Everything else is its own chunk,
loaded when it is first needed and warmed in the background once someone is
signed in.

| What | How | Where |
| --- | --- | --- |
| Route pages (Agents and its pages, Automations, Artifacts, Plugins, Workflows, Login, Share, Terms, Privacy, Not found) | `React.lazy` over one loader per page; `ChatView` and `LegacyTasksRedirect` stay eager | `app/routeLoaders.ts`, `App.tsx` |
| Waiting for a chunk | `<Suspense fallback={<PageFallback/>}>`: around the routes in `App.tsx` (full screen), the shell's outlet and the Agents outlet (`overlay`, over the chat, sidebar still usable) | `shared/ui/page-fallback.tsx` |
| Settings, file preview | Always-mounted panels become lazy, mounted the first time they open and then kept (their close animation and state are unchanged) | `app/WorkspaceShell.tsx` |
| The avatar's space | `React.lazy` over `loadAvatarSpace`: three.js, the engine and the menus, fetched when the pointer reaches the Voice / Avatar switch or a voice session opens on the avatar. Its pictures are separate files, fetched when a menu shows them. Nothing outside `features/avatar` may import three.js or `lib/engine` values (types are fine) | `features/voice/lib/loadAvatarSpace.ts` |
| Charts in answers | `LazyChartCard`: recharts loads with the first chart; a skeleton holds its place | `features/chat/components/message_parts/LazyChartCard.tsx` |
| Prefetch | `prefetchRouteChunks()` runs once signed in, on `requestIdleCallback` (Safari: a short timeout), one chunk after another, failures ignored | `app/routeLoaders.ts` |
| Vendor chunks | `react`, `radix`, `data` (TanStack Query, Zod, Zustand), `i18n` (i18next, react-i18next) split by `manualChunks`, so they stay cached across releases. Only libraries the first page loads anyway may join a group | `vite.config.ts` |
| Agent icons | An explicit `AGENT_ICONS` map, never `import * as Icons` (that shipped all of Lucide). A new icon choice is added to the map too; `agent-icons.test.ts` checks the picker, templates and platform agents | `shared/lib/consts/icons.ts` |

**Delivery (nginx).** The Dockerfile writes a `.gz` beside every text asset and
nginx serves it with `gzip_static` (`gzip on` covers the rest; every `/api/`
location keeps `gzip off`). Hashed files under `/assets/` are cached for a year
(`immutable`) and a missing one is a real 404; `/brand/` images for a day;
`index.html` is `no-cache`. The browser security headers live in
`security-headers.conf`, included by the server block **and** by every location
that sets its own `Cache-Control`: nginx's `add_header` does not merge, so a
location that adds a header without that include would serve the app with no
CSP or HSTS.

**Rendering while a run streams.** A run event arrives about once per token, so
everything it touches keeps its identity when the event changes nothing:
`patchRowById` (the sidebar list) and `nextLiveThinkingState` (the thinking
state) in `features/inference/runState.ts` return the previous value, and the
current conversation is only replaced when a message, a summary or the run's
flags change. Effects depend on the facts they need (`Boolean(conversation)`,
"draft is empty"), never on the conversation object or the draft text. Objects
handed to memoized children or to a context (`Streamdown`'s `mermaidConfig` and
`components`, `MarkdownRenderer`'s renderers, the `HitlProvider` value) are
module constants or `useMemo`, and window listeners read the latest handlers
through a ref and register once (`useKeyboardShortcuts`).

On top of that (Phase 3): run state reaches React at most once per animation
frame (see `docs/flows/inference-streaming.md` § Phase 7). `ChatMessage` is
memoized, comparing the two branch switchers field by field; `ChatBody` hands
the rows stable callbacks from `useStableHandlers` (`shared/hooks/`) — never for
callbacks a row calls while rendering, like `resolveMessageAgent` — and gives
the live thinking state and the edit draft only to the message that reads them.
`TimelineSequence` gives each `CoTBlock` a stable toggle per block key. While an
answer ends inside an open code block, `Response` hands Streamdown its text at
most every 150 ms (`useCodeFenceThrottle`), since each change re-highlights the
whole block; prose is never held back.

**Typing and the shell (Phase 4).** The composer's draft lives in the workspace
store (`draft` / `setDraft`), not in the shell: `useComposer` (which runs in
the shell) reads only `draftIsEmpty` and hands out `getCurrentMessage()` for
handlers to read when they run; `DraftComposer` is the one component subscribed
to the text (with the slash menu), and the textarea's auto-grow lives in
`ChatInputBar` with it. A keystroke therefore re-renders the input bar only.

**The phone's keyboard.** `interactive-widget=resizes-content` in `index.html`
makes the page as tall as what is left above the keyboard, and the shell is
`h-dvh` on a phone, so the composer sits right on top of it (Chrome and Firefox
on Android; Safari does not know the setting and slides the page up instead).

**The one-row composer.** In a conversation and on the new chat alike, the
composer is one row — "+" (and a mode chip), the text, Edits / effort, mic and
send — while the text fits on that line; focus, menus, dictation and IME input
never open it. It opens into two rows (the text above the controls) when the
text wraps at the one-row width (measured before paint, not counted) or holds
a newline, when there are attachments, or when a chip leaves too little room
to type (a phone). Once open it stays open until the draft is empty and
nothing is attached, so it never flips at the boundary
(`features/chat/lib/composerLayout.ts`, `composerOpens`). One grid with the
same columns in both states (`"left text right"` ⇄ `"text text text" "left .
right"`): only the text's area moves; "+", Edits, mic and send keep their exact
screen position, and the textarea is never remounted. The card is one box
whose height follows its content on one clock (`hooks/useComposerHeight.ts`:
200 ms ease-out growing, 160 ms shrinking, continuing from where it is when
the text changes mid-way; instant under reduced motion), with fill, hairline
and halo inset in it. This is a deliberate height animation: the card's height
is layout, and the conversation above (pinned by `ChatBody`'s resize
observer in the same frame) or the new chat's greeting must move with it — a
transform-only version left them jumping on a second clock and showed a seam.
The outer dock box animates its height only across a swap (chat ⇄ voice bar,
a takeover). On the new chat the chat bar takes a negative top margin of the
card's growth, so the bar grows upwards from its centred spot and its buttons
stay put.

**Data loading (Phase 5).** The `QueryClient` defaults to `staleTime: 30_000`,
no refetch on window focus, `retry: 1`; the canvas's mutable queries opt back
to `staleTime: 0`. The session bootstrap reads the IndexedDB snapshot in
parallel with the session restore and raises `sessionReady` before the five
catalogs load, so a deep-linked conversation's detail request starts at once.
Conversation details are cached per user in the `QueryClient`
(`features/chat/lib/conversationDetailCache.ts`, key `['conversation', userId,
id]`, painted from cache for 30 s, at most 12 per user) and only ever hold what
the server sent — a conversation changed on screen is dropped when you leave
it. The sidebar prefetches on hover/focus with 150 ms intent
(`usePrefetchConversation`). The query cache is cleared on logout, account
switch and any change of the signed-in user. Search aborts the previous request;
schedules are read once and kept by the live frames, never polled; workflows reload on tab return at most every 30 s.

**Bundle and paint (Phase 6).** One syntax highlighter: shiki, through the
shared `shared/lib/highlighter.ts` (grammars on demand, 200-entry LRU); thoughts
and secondary markdown are not highlighted. KaTeX and `rehype-raw` (parse5) are
lazy chunks: a build-only Vite plugin (`lazyStreamdownPlugins` in
`vite.config.ts`) points Streamdown's imports at `shared/lib/lazyRehype*.ts`, and
`useLazyRehypePlugins` remounts an answer once if it was drawn before a plugin
it needed had loaded. The greeting's SplitText and `ShimmeringText` are CSS
(no gsap, no `motion`). Rotating glows (composer, live cards: `LiveBorder`)
turn a pre-blurred element with `transform` and run only while focused, busy or
active; the orb and the pet render a still image below 32 px (the pet then
lays a CSS calm patch under its face) and their WebGL loop is capped at 30 fps
(sleeping on a timer between draws) with one decoded image per URL. The
greeting pet's scenes are Web Animations on transform and opacity, sampled once
when a scene starts. Its stage keeps one rAF loop, which writes a channel only
when it changes, and a 250 ms scheduler timer; nothing plays in a hidden tab.
**Tools while they are written.** One or several at once, the user sees them fill in:

| What | Where | How |
| --- | --- | --- |
| A file | `CoTBlock`, `tool_views/FileToolViews.tsx` | A row each, named once its path is closed (`partialToolArgs`), the newest lines typing in (`lib/liveText.ts`, no highlighting); a finished one is a plain row again. Collapsed, the block shows the calls made side by side (`newestSteps`), four at most |
| A sub-agent's start, a chart | `RunTimeline.drafts`, `drawDraft` (`block-registry.tsx`), `LazyChartCard` | Folded from the live-only `TOOL_DRAFT` ([contract](agui-protocol.md#calls-without-a-card-tool_draft)), kept beside the blocks and not in them, so a live answer's blocks are a reload's. The card that follows keeps its draft's key (`draftId`) and so its place. Gone when the answer goes on, asks or ends |
| The header | `liveCoTTitle`, `draftsTitle` | "Writing 3 files…", "Starting the researcher sub-agent…" |

**Long content opens up to a point.** Everything long inside an approval card, its record or a tool's row goes through `ScrollClip` (`features/chat/components/`): closed it is a preview, open it is at most half of the window (40 % on a phone, less inside a card with much around it: `lib/paneHeight.ts`) and scrolls inside, as a named group the keyboard reaches. What closes it stands outside of what scrolls. Don't give a pane a height of its own.

The voice pet's sound level is one WebAudio analyser per stream, written to a
CSS variable per frame (no React render). Long lists are virtualized through
`shared/hooks/useVirtualList.ts`: a sidebar section above 60 rows (memoized
`ConversationRow`), Artifacts always. Schedule and workflow rows animate
layout only for 1.5 s after a change the user made, never on a poll. Rule: an
infinite or per-frame animation must be compositor-only (`transform`,
`opacity`) and paused when its element is inactive.

**Animation performance.** Measured, not guessed: the perf lab
(`Documents\magenticx-design-previews\perf-lab`, tab "Perf lab" of the UI
preview hub on :5796) mounts the real shell (ChatSidebar, ChatMessage with
Response/CoT, composer, approval card, reply-wait pet, greeting pet, voice
body, Radix dialog/sheet/menu, toasts); measure an interaction with frame
times under 4x CPU throttling, a trace (style/layout/paint per second, style
invalidations by reason) and `document.getAnimations()`. The rules the fixes
follow, each with its numbers in a comment where it applies:

- **Change how, never what.** Same look, duration and easing; a fix that would
  change either is a proposal, not a fix.
- **No per-frame write to an inherited custom property on an ancestor of a
  large subtree.** A custom property inherits, so a value that changes every
  frame restyles everything below where it is set. Register it `inherits:
  false` and write it on the elements that use it. The pet does this for all
  of its per-frame values: the voice level (`useVoiceLevel` writes it on the
  four `data-voice-level` parts), the stage's gaze and head channels
  (`--pet-*`, written by the rig on the `data-pet-vars` eyes and pose), its
  own glance (`--companion-gx/gy` on the eyes' group) and the eased state
  amplitudes (`--companion-float` and the rest, set by every state, voice and
  still rule on the `.companion-layer` motion layers, each of which
  transitions its own). Never pass such values down with an explicit
  `inherit` on each child: that measured worse at rest than the inherited
  root value.
- **No idle `requestAnimationFrame`.** Any rAF callback makes the browser run
  a main-thread frame, and every running CSS animation on the page is
  restyled in it. A loop that only checks the clock sleeps on a timer between
  draws (`AnimatedLogo` waits on a `setTimeout` between its 30 fps draws), and
  a loop with nothing to play stops (the pet rig's loop runs only while a
  plan plays, woken by a `base` change, a start, stop or cancel and a plan's
  end, never after `destroy`).
- **No forced layout in a frame callback.** Read geometry in the event, while
  styles are clean (`useCompanionGaze` reads the pet's box in `pointermove`),
  and skip state updates that change nothing.
- **Hidden loops hold still.** An infinite animation under `opacity: 0`
  (a pet state's effects, and while speaking the three voices not shown) is
  `animation-play-state: paused`; SVG shapes are
  never composited, so a running one costs main-thread style and layout every
  frame.
- **Transitions name their properties** (`transition-smooth`/`-slow` list
  them; no `transition: all`), and nothing transitions every element of a
  large subtree at once (the private mode's colour fade skips `svg *`).

**Overlays.** Dialogs, sheets and modal cards dim the page with a plain scrim,
`bg-scrim` (`SCRIM` / `DARK_SCRIM` in `shared/lib/motion/panels.ts`; tokens
`--scrim` / `--scrim-alpha` in `styles/theme/light.css` and `obsidian.css`:
the ink at 45% on the light themes, near-black at 72% on Obsidian and in
`.dark` scopes). Never `backdrop-blur` behind a panel: it re-filters the whole
page on each frame of the open and close. The scrim fades in 200 ms and out in
130 ms (`PANEL_TIMING.backdrop`); the card keeps its own transform-and-opacity
motion. Kept on purpose: the media viewers (image lightbox, attachment
preview), the cookie-consent wallpaper and the chat's loading veil.

**One Radix layer stack.** Every Radix package that opens a layer is pinned to
the release set that shares `react-dismissable-layer` 1.1.11 (with
`react-focus-scope` 1.1.7, `react-portal` 1.1.9, `react-presence` 1.1.5,
`react-popper` 1.2.8): `react-dialog` 1.1.15, `react-dropdown-menu` 2.1.16,
`react-context-menu` 2.2.16, `react-popover` 1.1.15, `react-hover-card`
1.1.15, `react-select` 2.2.6, `react-tooltip` 1.2.8. Two copies keep two layer
and focus stacks: a popover in a dialog then fights it for focus, both take
the same Escape, and `<body>` can stay `pointer-events: none`. Upgrade them
together; `npm ls @radix-ui/react-dismissable-layer` must show one version
(`tests/agentic_ui/overlay-focus.test.tsx` guards the menu → dialog → popover
flow).

**Rules.** A new route page is lazy (add its loader to `routeLoaders.ts`, and to
the prefetch order if people open it often). A heavy library used by one panel
or block loads with that panel, not in the entry chunk. Reach into a `*_parts`
folder's light leaf (e.g. `attachment_preview_parts/registry`) rather than its
barrel when the barrel re-exports heavy components.

## The pet's scenes

The new chat's pet (`features/chat/components/GreetingPet.tsx`) is the
Companion on a **pet stage**. When the user is idle it plays a little scene now
and then; it reacts to the pointer, and it dozes off when left
alone. The engine is shared and knows nothing about the Companion, so a custom
agent's dot pet will play the same scenes later.

| Piece | Where | What it does |
| --- | --- | --- |
| Engine | `shared/lib/pet-motion/` (`index.ts` barrel) | `rig.ts`: plays a *plan* on a stage. It samples the plan's body pose into Web Animations, and the face drag, shadow and halo follow from the pose. Extra tracks move props, the travel wrapper or headline letters, and cues set the face. One clock lets a plan be held (Boo! and Hide & seek wait for the pointer), seeked (filmstrips) or cancelled gracefully: everything eases home. `math.ts` holds poses, easing, hops and geometry. `scene-kit.ts` holds the building blocks. `pointer.ts` tracks the page pointer. |
| Scenes | `scenes-objects.ts` (Bubble, Catch a star, Make a wish, Dandelion, Bubble trampoline, Balloon ride), `scenes-play.ts` (Juggle sparkles, Idea!, Firefly sneeze, Paper plane), `scenes-hiding.ts` (Peekaboo, Boo!, Behind a chip), `scenes-headline.ts` (Peek over the headline, Hide & seek, Hop along the words, Letter play), `scenes-letters.ts` (Tip a letter, Juggle the full stop — or the last letter), `acts.ts` (perk, nod off, wake, giggle, the hover wobble, look around) | Each `make(env)` lays itself out against the live page and returns `null` when a target it needs is missing (no composer, no headline, no suggestion with room beside it), so it is skipped. "Behind" the headline is a clip at the letters' cap line (`clipBelow`); behind a chip, the chip is lifted above the pet for the scene. A headline on two lines is played on its first. |
| Awareness | `awareness.ts` (`pet-awareness.test.ts`), `PET_AWARE` | What the resting pet notices between scenes: a suggestion under the pointer (it perks up and looks at it), the send button with a draft (`data-pet-send`; it grins and quivers), the headline (it leans down to read), the caret (a nod per key), a pointer lingering close by (curious), the composer's focus. It drives only the base channels, and hands them back while anything plays or comes first (a scene, a hover on the pet, sleep, a run). Off in a private chat (the persona acts) and under reduced motion. |
| Scheduler | `scheduler.ts` | Pure logic over an injected clock (tested in `pet-scheduler.test.ts`). The first scene plays after 8–12 s with no input, then one every 15–25 s, drawn from a shuffle bag so none repeats until all have played. Between scenes a look-around may play, at most every 8 s. Nothing starts while the user types or has a draft, a run is busy, the tab is hidden, the pointer is on the pet, it sleeps, or motion is reduced. A scene already playing runs to its end through pointer moves, clicks and the pointer on the pet (cutting it short snapped the pet back, whatever it held vanishing); a key press, typing, a run or a hidden tab ease it home. After 45–60 s with no input it nods off; any input wakes it. Timings: `shared/lib/consts/petMotion.ts`. |
| Hook | `shared/hooks/usePetStage.ts` | Wires a rig and a scheduler to a stage: the page's input, tab visibility, busy and typing. It also runs hover: the pet leans and squishes toward the pointer with happy eyes, its glow blooms and sparkles orbit it. Leaving gives a wobble back, and a click on the resting pet gives a giggle. While anything plays (a scene, a persona's act, the wobble) hover waits, and starts when it ends if the pointer is still on the pet. It returns the state to show (asleep, a scene's cue). |
| Stage | `shared/ui/pet-stage.tsx` + `pet-props.tsx`, `styles/pet-motion.css` | The stage box, a travel wrapper around the pet, and the props layer (SVG in the theme's orb glows, outlined in `--pet-edge` so they read on a light page). |
| Contract | `shared/lib/types/petMotion.ts` | A pet marks its layers `data-pet-part="body" \| "face" \| "shadow" \| "aura"` and gives its body's place in the stage (`PetGeometry`; the Companion: `COMPANION_PET_GEOMETRY`). The engine writes channels on the stage: `data-pet-face` (tokens: smile, blush, closed, wide, squint, sleepy, o, O, pucker, tiny, grin, cross), `data-pet-playing` (the act's id, for loops inside a prop), `data-pet-fx` (sparkle, burst), `data-pet-blink`, `data-pet-still`, `data-pet-gaze` with `--pet-gx`/`--pet-gy`, and `data-pet-head` with `--pet-hx`/`hy`/`hr`/`hsx`/`hsy`. The pet's own CSS maps them onto its face (`companion.css` § Pet motion channels). A new pet needs the parts, a geometry and that mapping, nothing more. |

On a send the whole greeting fades in 150 ms while the composer glides down (at once under reduced motion): the first message and its waiting pet take its place, so it never holds on for an act. The letter games move only the transforms of SplitText's `[data-split-char]` spans, so the text and its `aria-label` never change. Every inline style a scene borrows (a transform origin, a stacking order, the headline's `overflow`) is returned when the scene ends or is cancelled (`pet-headline.test.ts`). If the quote rotates mid-scene, the rig sees its letters leave the page and eases home.

Its name is Orbi (`PET_NAME`). It introduces itself (`common:pet.hello`) in a bubble beside its head
(`shared/ui/pet-bubble.tsx`, `shared/hooks/usePetHello.ts`): once a visit (`mx_pet_hello` in
sessionStorage), the first time the new chat's pet appears; never while it is disguised.

### The private personas

In a private chat the greeting pet goes undercover: it wears one of seven persona disguises and acts the part. Each new private chat (Private mode switched on over a new chat) picks one **at random, never the one the last private chat wore**. The pick holds for that chat: a re-render or a remount of the composer (a page over the chat, a reload) shows the same persona. Switching Private mode off (or leaving the chat, which turns it off) plays the disguise's exit back to the plain pet. Outside a private chat nothing of it renders. Only the greeting pet wears it; the compact waiting pet in a private chat's replies stays plain (a disguise at 32 px would not read).

| Persona | Look | Idle acts (★ new with a line) |
| --- | --- | --- |
| The Night Club Owner (`club`) | white fedora, white silk scarf, half-lidded eyes, a gold-tooth sparkle | adjust scarf, gold tooth, hat brush, ★ welcome nod (wink), ★ velvet rope |
| The Phantom Boss (`phantom`) | the orb dimmed to a silhouette with a violet rim, a very wide brim, only the eyes lit | lights flicker, slow turn, lights out, ★ fade away, ★ loom |
| The Lookout (`lookout`) | newsboy cap, a newspaper held up with two eye holes | lower the paper, rustle, eyes in the holes, ★ turn the page, ★ sidle |
| The Consigliere (`consigliere`) | pinstripe trilby and bow tie, browline glasses worn low, one raised brow | raised brow, peek over the frames, frames glint, ★ knowing nod, ★ straighten tie |
| The Informant (`informant`) | trench collar up over the mouth, hat pulled low, eyes darting | shifty glance, collar tug, brim pull, ★ lean in, ★ duck into the collar |
| The Don (`don`) | slanted fedora with a violet band, wraparound shades, a rose on the lapel | ★ hat tip, shades glint, shifty glance, ★ over the shades, ★ the rose, ★ slow nod |
| The Masked Incognito (`masked`) | no hat: a domino eye-mask tied on one side, a popped dark collar | ★ the mask slips, ★ wink, ★ pop the collar, shifty glance, ★ lift the mask, ★ sidestep |

Arriving, the disguise drops on (the hat lands with a small squash, the lenses glint), the pet glances around and whispers one of its three arrival lines. While the chat is idle (no typing, no run) it plays one of its acts every 6–9 s, each with one of its quotes (at least twelve per persona, no line shared) in a small bubble beside it, none repeated until all are said. The persona replaces the greeting scenes; hover, click and sleep work as before. Under reduced motion the disguise swaps in and out at once, with no acting and no lines.

| Piece | Where | What it does |
| --- | --- | --- |
| Pick | `features/chat/lib/privatePersona.ts` | `pickPrivatePersona(last)` (random, never `last`), `start` / `resume` / `endPrivatePersona` over one sessionStorage record `{persona, open}` (read through an id guard, with an in-memory fallback when storage is blocked), and `drawQuote` (the no-repeat quote bag). |
| Data | `features/chat/lib/privatePersonas.ts` | Each persona's entrance, arrival lines, quotes and acts (an act's id is the variant its disguise parts animate to), and `PERSONA_TIMING`. Types: `shared/lib/types/privatePersona.ts`. |
| Hooks | `features/chat/hooks/usePrivatePersona.ts`, `usePersonaActing.ts` | The first runs in `ChatInputBar` (always mounted while the greeting comes and goes) and turns Private mode switches into picks. The second runs the persona on `GreetingPet`: the entrance, the idle acts and lines, eye glances and face modes, whole-pet moves, and the puff between two personas. |
| Art | `features/chat/components/private_pet_parts/` | One file per persona's disguise, built from `DisguisePart` (an animated SVG group with hidden / shown / gone and its acts' variants; kit: `lib/privatePetArt.ts`), plus `PersonaOverlay` (the three slots), `PersonaWhisper` and `PersonaPuff`. Colours are tokens only (the pet's `--companion-*`, the incognito scope's primary and status colours). |
| Slots | `shared/ui/companion.tsx` `overlay` | `{under, face, body}`: drawn between the orb and the face, at the end of the face SVG (riding with the eyes), and over the face, all in the body's 100x100 space and moving with it. Each renders only when given. |
| Eyes | `styles/private-pet.css` | `data-persona-glance` and `data-persona-face` (lidded, wink, dark, glow) on the pet's wrapper reshape the Companion's own eyes. |

Tests: `private-persona.test.tsx` (the pick never repeats, the persona is stable within a chat and survives blocked storage, nothing renders outside private mode, reduced motion never acts).

The waiting pet in the chat (`AiTransitionIndicator`, also used by the builder's Try it and the agent map's detail) is a compact Companion at 32 px, so its liquid shader runs; below 32 px it would be a still image. Compact and thinking, it bobs with a squash on each beat, sways, glances up-left then up-right and breathes a ring out (`companion.css` § Compact thinking). The `dots` prop adds three pulsing dots beside it. The panel headers reuse the same compact thinking, without the dots. Under reduced motion only a gentle opacity pulse remains.

## The avatar

Voice mode's second face (`features/avatar`): one of 24 small furry characters
(Auri, Lio, Rodi, …) in a small 3D space the user can change and arrange.
It knows nothing of voice mode or the chat: `AvatarSpace` takes a state, a live
level, the words being said and how much the page's bar covers. What voice mode
passes it: [voice-mode.md](../flows/voice-mode.md#the-voice-body-the-avatar).

| Piece | Where | What it does |
| --- | --- | --- |
| Engine | `lib/engine/` | Plain three.js, no React, so the mobile app can take the same files. `stage.ts` runs the scene: camera, light, day and night, the character's own mind (strolling, sitting, playing, sleeping) and the pointer. `fluffs.ts` says who there is: a name, one of nine shapes and one of sixteen coats; `shapes.ts` finds each shape's skin and where its face, arms and hat go; `fur.ts` grows the fur (the skin drawn up to 32 times, 20 on a phone, fewer when it is small on the screen, in one call) and `trail.ts` makes it lag behind the movement; `body.ts` puts fur, feet, arms and face on joints; `avatar.ts` moves those toward a pose; `poses.ts` holds the poses, the same names as the Companion's states; `world.ts` holds the things and their physics; `spaces.ts` and `items.ts` the eight spaces and what can stand in them; `wardrobe.ts` hats and glasses; `sounds.ts` small noises made in the browser, off until asked for |
| Screen | `components/AvatarSpace.tsx`, `AvatarStage.tsx`, `avatar_parts/` | The canvas with the cloud over the character's head (placed every frame, outside React), and the bars: who (`CharacterPicker`: a button that opens onto all the portraits, a radio group), what it wears, where, the moves, the building tray |
| Styles | `styles/avatar.css` | Container queries on the space's own width, not the window's: beside the sidebar or the canvas it is narrow on a wide screen too |
| Memory | `lib/avatarStorage.ts` | Character, clothes, space, arrangements and sound in this browser (`mx_avatar`), each field checked when read |
| Pictures of things | `hooks/useStageArt.ts` | The menus' small pictures are drawn from the engine's models the first time a menu needs them; the characters' portraits and the spaces are `.webp` files |

The engine's own colours (fur, wood, sky) are artwork and stay in the engine; the
theme gives the primary colour and light or dark (`stageColors.ts`). The characters
have no model files: their bodies are made in code, so choosing one downloads
nothing. All of them share one fur program, and those of one shape share its
skin, so the other shapes and the materials of every space are made ready one by
one while the page is idle and changing either does not make the page stand still.
What a thing or a ground never moves is drawn as one mesh per material (`settle.ts`),
so a part its own `tick` or `tap` moves must be marked `loose`, or it stands still;
`avatar-settle.test.ts` uses every thing and fails on a forgotten one. Lamps are
worked out only where they reach. The clothes and things are pictured one at a time.
A star has no arms of its own (its side points are its arms), so
`avatar-characters.test.ts` takes every character through every state. A `Stage`
is disposed with its canvas and gives its WebGL context back at once, since a
browser keeps only a few. A new character is one entry in `CHARACTERS` and
`FLUFFS` (`fluffs.ts`) and its portrait, `pictures/<name>.webp` (208 px,
transparent, rendered in Blender from the same shape and coat); a new shape is a
form and a plan in `shapes.ts`.

## The first-visit welcome (plan 49)

A brand-new account comes back from its identity provider to `/login?welcome=1`. The sign-in page restores the session as always but does **not** hard-reload into the app: it pauses, turns its card to stardust and starts a short story on the sign-in sky, then opens the chat with a client-side navigation and the story's pet flies onto the chat's greeting pet; a pet-led tour follows. The welcome plays once, for that first sign-in; there is no replay. Every other sign-in reloads exactly as before.

| Piece | Where | What it does |
| --- | --- | --- |
| Flag | `shared/stores/welcomeStore.ts` | `phase`: `idle → story → flying → tour → idle`, forward only (out-of-order calls are ignored). Also the picked interests and the card's box for the dust. Story and tour never pass props: each reads the phase. |
| Sign-in hook-in | `pages/Login.tsx` | With `?welcome=1` and a restored session: saves the session, drops the hint from the URL (a refresh mid-story is an ordinary sign-in), and after `BACK_PAUSE_MS` sets its own `dissolving` state (`data-dissolve` / `data-welcome-fade`, keyframes in `styles/welcome.css`) and calls `start(cardBox)`. |
| Overlay | `app/WelcomeOverlay.tsx`, mounted in `App.tsx` beside `<Routes>` | Draws the story (lazy chunk `loadWelcomeStory`) while the phase is `story` or `flying`. Above the routes because `/login` and the workspace are sibling routes: an overlay owned by either would unmount mid-flight. |
| Story | `features/auth/components/welcome/` | `WelcomeStory` (scenes: signing → hello → interests → theme → team → enter), `Stardust`, `Arrival`, `ShootingStar` (+ `Landing`, `AfterLanding`), `TeamHub` (from 640px: the constellation around the pet) / `TeamList` (a phone: a column), `TeamStar` (+ `StarOrb`, `AreaLabel`, `AreaDetail`, `ForYouMark`), `ThemeChoice`, `Words`. The pet is mounted once and pinned at one spot for every chapter (`storyStage` in `lib/welcomeHub.ts`: from 640px the constellation's centre, on a phone the top centre); each chapter's words sit above it and its choices below it, crossfading in and out (opacity and an 8px rise, exits at about 65% of the enter, chips and theme discs lightly staggered), so nothing jumps — the arrival lands there and the flight starts there. Skip intro, Esc and "Take me in" all end it the same way. Once the story moves past the interests chapter, the picks are saved on the account (`saveWelcomeInterests` → `users.interests`); a failed save never holds the story up. |
| Last chapter ("Your team is ready.") | `features/auth/lib/welcome.ts`, `lib/welcomeHub.ts`, `hooks/useWelcomeTeam.ts` | Five stars around the pet (`constellationFor`), each with the app's own icon for its area, a name and one line: **Omni** (the real catalogue's everyday agent's icon — the workspace store's, or a `getAgents` read on the sign-in page — else Sparkles), **Your agents & knowledge** (`AgentsIcon`), **Automations** (`Workflow`), **Plugins** (`PluginsIcon`), **Voice** (the composer's voice-mode waveform). "For you" (a cyan glow, `--welcome-for-you` in `styles/welcome.css`, and a mark): every interest but code lights Omni (which shows that interest's prompts); code lights your agents and plugins, research your agents, plans and data automations (data also plugins), "just look around" voice. From 640px wide (`HUB_MIN_VIEWPORT`) it is a constellation: the title at the top, the pet in the middle with a dotted ring, each star joined to the pet by a violet-to-cyan line from the pet's edge; positions follow the approved mock-up at 1280px and scale with the window (`hubLayout`: `s = min(1, width / 1280)`, the vertical scale never under 0.72, the bottom row's labels narrowing so they never meet; text never scales). On a phone a column under the pet, one branch line through the stars. The stars arrive one after another as shooting stars (`Landing`) and their lines draw in (`CONSTELLATION_DRAWN_S`); tapping a star unfolds its two lines (prompts to try, or what you can do) right under its own line (`AreaDetail`, a grid-rows unfold), tapping again folds it; the room under the pet is reserved for the bottom row unfolded, and the stars spread taller (`hubLayout`) until an unfolded top star clears the bottom star and the line under it. |
| Theme | `features/auth/lib/themeTransition.ts`, `styles/welcome.css` | next-themes' `setTheme` inside a View Transition; the "after" snapshot waits on a timer (frames are paused while a transition prepares), the crossfade lasts 0.7 s. |
| Flight | `features/auth/hooks/usePetFlight.ts` | Waits for `[data-tour="composer"]` and `[data-tour="greeting-pet"]` (2 s for the pet, then lands over the composer; 10 s and it gives up), then moves the flying copy every frame toward the greeting pet's live box (`offsetWidth`: the pet is still growing in). `GreetingPet` hides itself while the phase is `flying`; landing calls `land()`. |
| Tour | `features/onboarding/` | `TourLayer` (lazy chunk `loadTourLayer`, mounted by `WorkspaceShell` while the phase is `tour`), started from shadcn-tour (MIT). Steps in `lib/tourSteps.ts` target `data-tour` values on the real components: `composer`, `agent`, `approval`, `voice`, `private`, `history`, `workspace`, `agents`, `menu` (phone), `profile`, `providers`. The last step goes a bit inside: it opens Settings on Providers (`requestOpenSettings`), lights the provider list (above the Settings panel: the tour is `z-[110]`, Settings `z-[60]`) and asks for a key ("Got it" finishes; no Back, Settings stays open). It is left out while the user has an active provider (`useProviderList`). A step whose target does not appear within 500 ms (4 s for a Settings step) is skipped in the direction of travel (`useTourTarget`). Esc closes only the tour. |

Reduced motion: no falling stars, no dust, no flight path (a 200 ms move), plain fades. The copy comes from the `auth` and `onboarding` catalogues.

### Get started checklist

After the welcome, a **Get started** card sits at the sidebar's foot, just above the profile button (pattern from Odrion's "Getting started"). It holds seven short pet-led lessons, run on the **same tour engine** as the welcome: `components/GuidedTour.tsx` (spotlight, card, keys, missing-target skip, goodbye); `TourLayer` is the welcome's thin wrapper over it, `LessonTour` the lessons'.

| Piece | Where | What it does |
| --- | --- | --- |
| Card | `components/GetStartedCard.tsx` (+ `getstarted_parts/PetProgress`, `LessonList`, `GetStartedProgress`) | One pinned row at the rail's foot, like a nav item: the platform's pet (`Companion`, compact, idling) inside a gradient `ProgressRing` (`shared/ui/progress-ring`, `gradient`), drawn at 32px and eased to 28px beside "Get started" and "N/7" when the rail is open (the label fades in once the rail has widened). A click always opens the lessons panel beside it (above it on a phone): every lesson with its line, the next one lit, Skip on an open one; a row starts (or replays) its lesson. `GetStartedProgress` stays as a screen-reader-only progressbar. **Once every lesson is done or skipped it is gone for good** — there is no Hide button and no way back (the profile menu has no Get started item). Rendered by `WorkspaceShell` into `ChatSidebar`'s `getStarted` slot, under the Context row (open and collapsed); hidden while the welcome runs. |
| Lessons | `lib/lessons.ts` | `provider`, `chat`, `agent`, `automation`, `plugin`, `files`, `personalize`. Each is `TourStep[]` over real `data-tour` targets. A step can name its page (`route`, navigated with the router), a Settings section (`settings`), a control to press before looking (`click`, e.g. "New schedule" opens its dialog), `first` (the first drawn match) and `text` (one of several matches). |
| State | `hooks/useOnboarding.ts` → `shared/lib/api/onboarding.ts` | TanStack query of `GET /preferences/{user}/onboarding`; optimistic `PATCH` (rolled back with a toast). `lib/progress.ts` merges like the bridge (a done lesson stays done). |
| Run | `hooks/useLessonRun.ts` | Zustand: the running lesson; the shell mounts `LessonTour` (lazy chunk `loadLessonTour`) while one runs. "Skip lesson" on the first step marks it skipped; finishing a `tour` lesson marks it done. |
| Done detection | `hooks/useLessonSignals.ts` | From data the app already loads, no new polling: an active provider (`useProviderList`), any conversation, a custom agent in the catalogue, a schedule or workflow and a pool skill (the shell's lists, passed as `signals`), an MCP server (`useMcpServerList`), being on `/artifacts`. Each detected lesson is PATCHed done once per visit. `personalize` is done when its tour is finished. |

Existing accounts start with the card hidden (migration `0072_user_onboarding`, see `docs/flows/user-preferences.md`). A step's tour layer takes the pointer back from a Radix dialog it opened (`pointer-events-auto`, presses stopped before the dialog's outside-press dismiss), so a lesson can walk through the schedule dialog.

## Interface language (plan 54)

Every user-visible string comes from a catalogue: `features/<feature>/locales/<lng>.json`
(namespace `<feature>`), `shared/locales/` (`common`), `app/locales/` (`app`),
each with an `i18next.d.ts` beside it that types its keys. They are found by a
Vite glob in `shared/lib/i18n/catalogues.ts`, so a new namespace needs no
central edit, and each file is its own lazy chunk. `shared/lib/i18n/` holds the
engine (`initI18n` runs in `main.tsx` before the first render), device storage,
detection, the pseudo-locale and the `Intl` formatters (`useFormatters()` in
`shared/hooks/`). `App.tsx` wraps the tree in `UiDirectionProvider`
(`shared/ui/ui-direction-provider.tsx`) so Radix follows `<html dir>`. ESLint
fails on a hard-coded string anywhere in `src/` (`eslint.i18n-ratchet.js`; only the
legal pages are exempt). Conventions, the migration recipe and the Greek glossary:
[i18n.md](i18n.md).

## Adding to the frontend

- New endpoint/contract → a function in `shared/lib/api/<domain>.ts`, its schema in
  `shared/lib/schemas.ts`, its type in `shared/lib/types/`. The bridge side:
  [dialogue-bridge-reference.md](dialogue-bridge-reference.md).
- New feature → create `features/<feature>/{components,hooks,handlers,lib,locales}/`, keep it
  self-contained, and only reach into `shared/` (or another feature's public
  surface) — never the reverse.
- New shared primitive → `shared/ui` (shadcn) via `npx shadcn@latest add` (the
  `components.json` aliases point `ui`/`lib`/`utils`/`hooks` at `shared/`).
- A component/hook/handler used by a second feature → move it to `shared/`.
- New user-visible text → a key in every language of the folder's `locales/`,
  rendered with `t()`; never a literal ([i18n.md](i18n.md)).
