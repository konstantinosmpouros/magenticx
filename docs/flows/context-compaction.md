# Context compaction (manual and automatic)

A deep agent keeps the whole conversation in its model's context until the
context is nearly full. Then it **compacts**: it summarizes the older messages,
offloads the full history to `/conversation_history/<thread>.md` (which the agent
reads with [`look_back`](#looking-back-at-what-was-folded)), and works from `summary + recent messages`. deepagents stores a
compaction as one private key in the branch's LangGraph checkpoint,
`_summarization_event = {cutoff_index, cutoff_message_id, summary_message, file_path, created_at_index}`.

Plan 34 makes compaction something the user can trigger and see:

- **Manual.** The context gauge is a ring at the right of the row under the
  composer (`ComposerFooter`), after the approval mode: it fills as the window
  does. Hovering it shows a glance (the tokens, the percentage, the three
  groups). Clicking it only opens a small centred
  panel (the window, the conversation's spend, the model); the panel's
  **Compact** button, beside the reason it cannot compact yet (e.g. "past 5%"),
  is the one control that compacts — or the `/compact` slash command. It
  compacts now, between turns, after the visible branch's latest answer. The compaction is recorded on that answer
  (`messages.compaction`). A toast offers **Undo** while nothing has been sent
  after it.
- **Automatic.** When the summarizer fires on its own (95% of the window)
  mid-answer, the run streams a new AG-UI event, `CONTEXT_COMPACTION`, and the
  answer's timeline shows the same divider inline.

**What the gauge measures.** Everything the main agent's latest model call
carried — its instructions, tool definitions, skills, memory, sub-agents and
the conversation — as the provider counted it (`messages.context_tokens`):
exactly what the agent received. Agents answering in one conversation share
its history (one checkpoint thread) but each brings its own instructions and
tools, so the reading belongs to the agent that sent the call, and the panel
names it beside the model ("Omni · gpt-5"). The panel is compact
(`ContextBreakdown.tsx`): the window as one bar — its parts drawn in turn
from the left, the rest empty, the compaction notch on it — then
the parts in three groups as tiles — *System* (agent instructions, platform
instructions, your preferences, memory, skills), *Tools* (tools, MCP tools,
sub-agents) and *Messages* (your messages, agent replies, tool results,
summary of earlier turns) — one open at a time, System first, with its parts
listed under it. Every percentage is of the whole window, like the gauge,
so the parts add up to its reading. Then one line of what the conversation spent and the
**Compact** button. Hovering the ring shows a glance (a hover card with
the bar and the three group totals). The parts come from
`messages.context_breakdown`: the agents service sorts the call's
final payload — read in `on_chat_model_start`, after every middleware, so
deepagents' skills and memory sections are in it — into those parts
(`harness/middlewares/context_breakdown.py`) and splits the provider's exact
total in their approximate proportions, so the parts add up to it. An answer
compacted afterwards shows the estimate after the compaction and no
breakdown; an answer from before migration `0084` shows the total alone.

**Every agent that shares the thread carries the summarizer.** The Workflow
builder (a plain `create_agent` loop) runs the same
`ConfigurableSummarizationMiddleware` as the deep agents, offloading to the
same per-conversation disk: it honours a compaction another agent made, it
compacts a long history itself at 95%, and the panel's **Compact** works after
its answers.

Both appear as a divider in the chat ("Compacted chat · manual · 81K tokens
freed", over a wavy rule). Its row expands to show the counts and, for a
manual compaction, the summary. The summary call's spend is booked under its
own usage scope, `compaction`.

---

## Services Involved

```mermaid
flowchart LR
    UI["agentic_ui<br/>ContextMeter (composer ring + panel)<br/>CompactionMarker"] -->|"POST /v1/conversations/{user}/{conv}/compact[/undo]"| BR["dialogue_bridge<br/>engine/conversations/compaction.py<br/>Redis lock compaction:{conv}"]
    BR -->|"POST /agents/{slug}/compact[/undo]"| AG["agents<br/>harness/checkpointer/compaction.py"]
    AG -->|"read head · write _summarization_event"| CK[("agent_runtime<br/>LangGraph checkpoints")]
    AG -->|"/conversation_history/{thread}.md"| FS[("conversation volume")]
    BR -->|"messages.compaction · checkpoint_id · usage"| DB[("chat_db")]
    RUN["a run (auto compaction)"] -->|"CONTEXT_COMPACTION started/done<br/>TOKEN_USAGE purpose=compaction"| BR
```

---

## Phase 1 — Manual compaction

```mermaid
sequenceDiagram
    participant UI
    participant Bridge
    participant Agents
    UI->>Bridge: POST …/compact {messageId}
    Bridge->>Bridge: finished, committed leaf answer? deep agent? user may run it?
    Bridge->>Bridge: require_run_models · provider keys (409 / 428)
    Bridge->>Bridge: SET NX compaction:{conv} · no active run
    Bridge->>Agents: /compact {thread, expected head = answer.checkpoint_id} + X-Provider-Credentials
    Agents->>Agents: head == expected? → cut at the latest question → summary + offload
    Agents->>Agents: head still == expected? → write _summarization_event
    Agents-->>Bridge: {status, checkpoint_id, before/after, summary, usage}
    Bridge->>Bridge: answer.compaction + checkpoint_id · usage (scope compaction) · one commit
    Bridge-->>UI: {status: compacted, message}
```

| Key fact | Value / detail |
| --- | --- |
| When | Once the context is past **5%** of the window — the ring's own reading (the last reply's prompt over the window). The panel's Compact button stays disabled until then, and the agents service enforces the same floor (`SUMMARIZATION_MANUAL_MIN_FRACTION`). |
| What can be compacted | Always the branch on screen: its latest message, if it is the agent's finished answer (`completed`, not an error) with a committed checkpoint and no children, on a **deep agent** the user may run. Anything else gets a 404, 409 or 422 with the reason. The panel shows the same reasons beforehand. |
| How much is kept | The **latest exchange**, whole: the cut is made at its question, so its tool calls and answer stay with it. Everything before it is summarized — on a second compaction, that is the previous summary plus everything after it. Automatic compaction cuts at the same place. The counts shown ("N messages summarized · M kept") count only what the person sees: questions and the answer closing each turn, never tool calls, tool results or an earlier summary. |
| What the summary reads | All of what is folded (`trim_tokens_to_summarize=None`), without the `<context>` line (the user's local time) each run puts on its new user message. deepagents would trim it to the newest 4000 tokens, which left nothing to read once a single answer exceeded that. A summary call that raises, and LangChain's stand-in texts, are refused as a failure (502; `401 provider_key_invalid` when the provider refused the key). |
| Nothing to compact | Under the 5% floor, or when there is nothing older than the latest exchange (an earlier summary alone is not summarized again): the reply is `{status: "nothing_to_compact"}` and nothing is written. |
| Figures | `tokens_before` is the last reply's provider-reported `total_tokens` (or the previous manual compaction's `tokens_after`). `freed` is the summarizer's approximate count of the summarized messages minus the summary. `tokens_after = before − freed` is an estimate; the next answer reports the real prompt. |
| Spend | One `message_usage` row (`scope=compaction`, `agent_name=Compaction`) on the compacted answer. Conversation totals and daily rollups are incremented by tokens, one model call and model time, but **0 answers**. |
| Timeout / rate limit | The agents call is bounded by `HTTP_COMPACTION_READ_SECONDS` (240 s, below nginx's 300 s on `/api/`). `compaction_rate_limit` allows 10 per 600 s per user, shared with undo, and runs after auth and CSRF. |

---

## Phase 2 — Concurrency guards

A compaction rewrites the state a run would build on, so each side refuses the other:

| Guard | Where |
| --- | --- |
| Redis lock `compaction:{conversation_id}` (`SET NX EX 300`), held for the whole request | `engine/conversations/compaction_lock.py`. `create_inference_run_record` refuses a run with a 409 while it is held. A Redis error on the probe lets the run through, because the next guard still holds. |
| No active run (`queued` / `running` / `cancelling`) in the conversation | `engine/conversations/compaction.py` (409) |
| The branch's head must equal the answer's `checkpoint_id`, checked **before summarizing and again right before writing** | `harness/checkpointer/compaction.py`, which raises `CompactionConflict` (409) |
| The composer holds sends while compacting | `useChatWorkspace` adds `useConversationCompaction`'s `compacting` status to the send handler's `isSendingMessage` |

---

## Phase 3 — Undo

`POST …/compact/undo {messageId}` is allowed while the answer still has no
children and within 10 minutes of compacting (`UNDO_WINDOW`; the toast offers
it for 10 s). The agents service verifies that the compaction is still the
head, then writes back the parent checkpoint's `_summarization_event` (possibly
`None`) as a new head. The bridge moves `checkpoint_id` to that head. If the
answer had been compacted twice, its record goes back to the first compaction,
kept under `compaction.previous`; otherwise it gets `undone_at`. The spend
stays booked, because it happened.

---

## Phase 4 — Automatic compaction inside a run

| Step | Where |
| --- | --- |
| The summary call streams on `messages` with `lc_source=summarization` | The normalizer drops its text. On the first chunk from the orchestrator it emits `CONTEXT_COMPACTION {phase: started, trigger: auto}`, and once per call `TOKEN_USAGE {purpose: compaction}`. |
| deepagents returns `ExtendedModelResponse` with a new event | `ConfigurableSummarizationMiddleware.awrap_model_call` stamps `response_metadata["mx_compaction"] = {freed, summarized_messages, kept_messages}` on the reply |
| The reply settles in `updates` | The normalizer emits `CONTEXT_COMPACTION {phase: done, tokens_after = reply's input_tokens, tokens_before = after + freed, window}`, before that reply's `TOKEN_USAGE` |
| Bridge | The events land in `raw_events`. A `purpose: compaction` usage is grouped as `("compaction", "Compaction", model)`. |
| UI | The timeline reducer folds the event into a `compaction` block, which the block registry renders as the divider. A block still `running` when the run is no longer live never finished, and is not shown. |

---

## Looking back at what was folded

A summary drops details. `look_back` (`harness/tools/look_back/`) finds them in the history file: every deep agent has it, a sub-agent whatever its tool list, and it asks like any other read.

| Question | Answer |
| --- | --- |
| What it reads | The history of the run's own thread and nothing else: the `file_path` of the compaction in the run's state, else `/conversation_history/<thread_id>.md`. **No argument names a file, a conversation or a user**; a path outside that folder is refused. A sub-agent has its own thread, so it reads its own history |
| Arguments | `words` (no case or accents, exact endings not needed), or `message` (a number from an earlier look: that message with what stood around it), or neither (the latest stretch). `page` goes on |
| How much | At most 8 matches of 1,000 characters (a long message shows up to 3 of its places, the rarest words first), a stretch of 12,000 or one message 8,000 at a time |
| How far back | Every compaction of the branch. A branch made by an edit names its source's file, so its own first compaction starts by copying that one (`_aoffload_to_backend`). Messages folded twice, because a compaction was undone and made again, count once |
| Images | Named by their kept path (`/conversation_history/media/…`), which `view_image` opens |
| When | The prompt section `look_back_prompt.py` and the tool's description: only for something no longer in view that the summary does not settle, one focused search first |

The summary message says that the text is kept and to use `look_back`; it no longer names the file. The path rides in the message's `additional_kwargs["mx_history_path"]`.

**In the chat** the step is "Looked back in this chat", with the words looked for. Its result on the AG-UI stream is not the text the model read but the tool message's artifact: `{"compacted": bool, "passages": [{"who": "user" | "agent" | "note" | "tool", "when": ISO time or null, "text": …}]}`, at most 6 quotes of 400 characters; `note` is another agent, and a `tool` passage has no text. No path, number or raw output. Older chats, where the agent read the file with `grep` or `read_file`, show the same title and no body (`features/chat/lib/lookBack.ts`).

---

## Provider keys (plan 47)

Compact and undo both run on the **user's own keys**: undo calls no model, but the agents service rebuilds the agent's graph to rewind its checkpoint, and that graph's models are built on the user's keys.

| Step | Detail |
| --- | --- |
| Check | Before the compaction lock is taken, `model_availability.require_run_models` resolves the agent's model slots with the user's overrides and requires every provider to be active: `409 provider_inactive` / `provider_key_invalid`, `428 provider_key_missing` |
| Keys | `providers.required_headers(..., kind="compaction")` sends them in `X-Provider-Credentials` (plus `X-Provider-Endpoints` for a custom server, `X-Provider-Options` for provider settings); the overrides go as `model_overrides` in the context, so the summarizer is the model the user runs |
| A rejected key | `providers.raise_if_key_rejected` turns an agents `401 provider_key_invalid` into the provider's `broken` state and the same `409`. The compaction endpoint answers that `401` when the provider refused the key for the summary call (`auth_failure_provider` over the summary error's chain, `key_invalid_error`); any other failed summary call is a `502` |
| Automatic compaction | Runs inside the run, on the run's own keys |

See [keys-and-providers](keys-and-providers.md).

## Sharp Edges and Behavioral Notes

- **The compaction lives on the answer, not on a message of its own.** The tree, branch threads and `nearest_committed_ai` need no change. Children of the compacted answer resume from (or fork from) the compacted head. Retrying the compacted answer forks from the answer before it, correctly without this compaction.
- **Edit/retry forks keep compactions.** `seed_thread_from_checkpoint` copies the source checkpoint's `_summarization_event` with a second write attributed to the `model` node (`carry_compaction`). A write through the graph's input drops private channels, so without it every fork of a compacted branch would start from the full raw history.
- **State is read through the graph, never the raw checkpoint.** Deep agents keep `messages` in a delta channel: one saved checkpoint holds only the latest change, and the full history exists only once `aget_state` replays it. Reading the raw checkpoint saw an empty conversation, so every manual compaction answered "nothing to compact". The tests run against a real deep-agent graph for this reason.
- **LangChain answers some failures with a stand-in text** instead of raising: `"Error generating summary: …"`, `"Previous conversation was too long to summarize."`, `"No previous conversation history."`. The manual path treats each as a failure (502) and writes nothing; saving one would replace the history with that sentence.
- **Sub-agents** (background tasks) run the same summarizer on their own thread. Its events go to the task's own stream, not the conversation's timeline, and the summary call is booked with the task's usage (scope `subagent`). A task cannot be compacted by hand.
- **Shared links never carry the summary.** Share snapshots copy an explicit field list without `compaction`. Clones (fork, shared-continue) do not copy it either, because a clone starts a fresh thread. The data export does include it.
- **Agents without a summarizer** have no compaction point: the bridge answers 422 for an agent that is not a deep agent, and the agents service answers `unsupported` (also 422) for a deep agent whose stack drops it. The panel explains it cannot compact.

---

## File Map

| Concern | File |
| --- | --- |
| Summarizer, stamp, manual twin | `magenticx/agents/harness/middlewares/summarization.py` |
| Looking back | `magenticx/agents/harness/tools/look_back/{tool,history}.py`, `harness/prompt_engineering/prompts/look_back_prompt.py`; `…/chat/lib/lookBack.ts`, `…/message_parts/tool_views/LookBackView.tsx` |
| Compact / undo on a checkpoint | `magenticx/agents/harness/checkpointer/compaction.py` |
| Fork keeps compaction | `magenticx/agents/harness/checkpointer/fork.py` (`carry_compaction`) |
| Endpoints | `magenticx/agents/router/inference.py`, `magenticx/agents/utils/compaction.py`, `magenticx/agents/schema/inference.py` |
| AG-UI event | `magenticx/agents/harness/agui/{events,emitter,normalizer}.py` |
| Bridge flow, lock | `magenticx/dialogue_bridge/engine/conversations/compaction.py`, `engine/conversations/compaction_lock.py` |
| Bridge routes, DTOs | `magenticx/dialogue_bridge/router/conversations/conversations.py`, `schema/conversations/compaction.py`, `schema/conversations/messages.py` (`MessageCompactionOut`) |
| Column | `messages.compaction`, migration `0035_message_compaction` |
| Ring, glance, panel | `magenticx/agentic_ui/src/features/chat/components/ContextMeter.tsx`, `ContextBreakdown.tsx` (rendered in the composer's footer by `pages/ChatView.tsx`) |
| Marker | `…/chat/components/message_parts/ConversationMarkers.tsx` (`CompactionMarker`), `ChatBody.tsx`, `block-registry.tsx` |
| Hook | `…/chat/hooks/useConversationCompaction.ts` |
| Timeline | `magenticx/agentic_ui/src/features/inference/timeline.ts` (`foldCompaction`), `agui.ts` |
