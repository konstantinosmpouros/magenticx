# Notifications on the phone

When something happens that a person is waiting for, and they are not looking, their phone says so: an answer is ready, a schedule or a workflow has finished, or one of them has stopped for an approval or a question. And an agent can tell them something itself while it works ("The price dropped to €320"). The `dialogue_bridge` decides and sends; Google (Firebase Cloud Messaging, FCM) delivers to the mobile app. A notification is one row in `chat_db`, written in the same transaction as the event it is about, and a small loop sends it a moment later. So nothing is told that did not happen, and a restart loses nothing.

---

## Services Involved

```mermaid
flowchart LR
    APP["mobile app"] -->|"its address, after sign-in"| DB["dialogue_bridge"]
    WEB["agentic_ui"] -->|"the switches, what is on the screen"| DB
    DB <-->|"push_devices, notifications"| PG["chat_postgres"]
    DB -->|"sign the token request"| KMS["OCI KMS"]
    DB -->|"message, by bridge_egress"| FCM["Google FCM"]
    FCM --> APP
```

---

## From an event to the phone

```mermaid
sequenceDiagram
    participant E as Run / task / workflow
    participant P as chat_postgres
    participant S as Sender loop
    participant G as Google FCM
    participant A as Phone
    E->>P: the run's new state + one pending row (same commit)
    Note over P,S: 10 seconds; a schedule that could not start, at once
    S->>P: claim the row (60 s lease)
    S->>S: not answered or seen meanwhile?
    S->>G: one message per phone
    G->>A: notification
    S->>P: sent / dropped / failed
    Note over E,A: a question that was sent, and is over now
    E->>P: one withdraw row
    S->>G: silent message with its tag
    G->>A: the app takes it off
```

## Phase 1: The phone gives its address

After sign-in, on every start and when Google changes it, the app sends its FCM token with `PUT /v1/notifications/{user}/device`. The address is tied to the **session** (`push_devices.session_id`, cascading from `user_sessions`), so signing out, on the phone or from Your devices on the web, forgets it with no code of its own. An address that comes from a second account moves to it: one phone never tells two people's news. With it goes `withdraws: true` when that app can take a notification off again ([below](#taking-a-question-back)); it is said anew each time, and an app that leaves it out cannot.

| Key fact | Value |
| --- | --- |
| Who may give one | An app session only (bearer). A browser gets 403 |
| Shown back | Never. `GET /v1/notifications/{user}` returns device and system names |

## Phase 2: What is told

| Event | `kind` | Written by |
| --- | --- | --- |
| A chat's answer ended, well or badly | `answer` | `_mark_run_*` in `engine/inference/runs/finish.py`, and the restart cleanup |
| A run stopped for an approval or a question | `needs_you` | `engine/inference/runs/manager.py`, once per pause |
| A background task stopped for one | `needs_you` | `apply_status_entry` in `engine/inference/tasks/tasks.py` |
| A schedule's run, by the clock or "Run now", ended or stopped for one | `answer`, `needs_you` | The same two as a chat; a run given up by `reap_timed_out_fires` (10 minutes of work, or 12 hours of waiting for its user) |
| A schedule's time came and no run could start (its agent is gone, a provider is off) | `answer`, failed, about the schedule and no chat | `notify_schedule_not_started`, from `_record_not_started` in `engine/automation/scheduled_tasks.py`, once for each such run |
| A workflow's run ended, well or badly | `automation` | `_set_status` in `engine/automation/workflow_runs/transitions.py`, and the restart cleanup in `watchdog.py` |
| A workflow's run stopped for an approval | `needs_you` | `_set_status` |
| An agent has something to tell, in the middle of its answer | `from_agent` | `notify_from_agent` in `engine/notifications/from_agent.py`: [An agent's own notification](#an-agents-own-notification) |

Not told: what the person stopped, a "Try it" chat of the agent builder, a test run of a workflow, an account waiting to be deleted, someone with no phone. `dedup_key` is unique, so the same event is told once whatever is replayed. Nor a schedule's slot that was skipped because something of it was still going, or a "Run now" that could not start: whoever pressed it got the error on the screen. A workflow that could not start at all is **not told yet**.

**Who decides.** The switch of its kind and the item's own, and both must agree (`_why_not` in `produce.py`):

| Where | What it says |
| --- | --- |
| Settings → Notifications, **Questions and approvals** (`notify_questions`) | Everything that waits for the person (`needs_you`), in a chat, a background task, a schedule or a workflow |
| Settings → Notifications, **Finished answers / Schedules / Workflows** (`notify_answers`, `notify_schedules`, `notify_workflows`) | What ended there, well or badly; for schedules also one that could not start |
| Settings → Notifications, **Messages from your agents** (`notify_agents`) | What an agent tells them itself, in a chat or a schedule (`from_agent`) |
| **Notify me** in the schedule's form (`scheduled_tasks.notify`) or the workflow's settings (`workflow_definitions.notify`, copied to `workflow_runs.notify` when a run starts) | That one: nothing of it is told when off |

All of it is on until the person changes it. The workflow's stored `mode` is still three-way in the agents service; the screen writes `every_run` or `never`, and the bridge reads anything but `never` as on.

### An agent's own notification

The built-in tool `notify_user(message)` puts a short text of the agent's own on the phone while it works, and the agent goes on. It uses the same row, loop, `dedup_key` and "seen" as everything else here.

```mermaid
sequenceDiagram
    participant A as Agent (agents service)
    participant B as dialogue_bridge
    participant P as chat_postgres
    participant W as Open chat (web)
    A->>B: POST /v1/internal/conversations/{id}/notify
    B->>B: this user's answer, in progress? a phone? the switch? under 3?
    B->>P: one row, kind from_agent, with the text
    B-->>A: queued / limit / no_phone / off
    W->>B: seen, when the call and its result appear
    B->>P: sent, dropped or failed: the text is cleared
```

| Key fact | Value |
| --- | --- |
| Who has it | The main agent of a chat or of a schedule's run: the bridge puts `notify_user` in the run's context (`may_notify_user`). Not a background sub-agent, a workflow's step, a "Try it" trial, or an agent behind a command |
| Whose phone | The run's user. The bridge checks that the answer is being written now in that user's conversation (`answer_in_progress`); the model gives only the text |
| Limit | 3 for each answer (`MAX_PER_ANSWER`), counted in the rows under a lock on the answer. A run that goes on after an approval is the same answer |
| Told once | `run:{run}:told:{sha256 of the tool call's id}` |
| The text | One line, white space collapsed, control and invisible characters out, 200 characters at most (`agent_text`). Never logged. It stays in `notifications.message` only while the row waits: sent, dropped or failed, it is cleared |
| When | After the same 10 seconds, taken back when the person is looking, in a schedule's chat too |
| Nothing sent | Without a phone, with the switch off or past the limit no row is written, and the tool's result says so, so the agent tells the person in its answer and never says that it notified them |
| Approval | Never asks, in any mode: only the person's own phone rings, and in a schedule nobody is there to approve |

## Phase 3: Told at once, or only when nobody is reading

| What | When |
| --- | --- |
| A schedule that could not start | At once, always. There is no page to have in front |
| A chat, one a schedule made too: an answer, a question, an approval, a background task's, its agent's own message | After 10 seconds (`DELAY`), unless it was seen or answered meanwhile |
| A workflow's run: it ended, or waits for an approval | The same |

**Seen** is said by the screen, web or app: `POST /v1/notifications/{user}/seen`, with the `conversation_id` or the `workflow_id` of what is in front, exactly one of them (422 otherwise). With a `conversation_id` it takes back what is still pending of that chat (`seen`) and takes the [unread mark](conversation-management.md#unread) off it. When a [schedule](scheduled-tasks.md) made the chat (`conversations.scheduled_task_id`), it takes back what is pending of **every** chat of that schedule: its person is told when they are in none of them. Only the notifications: the others stay unread. The web (`useSeenOnScreen`) says it when the chat is the one open, its tab is visible **and** the mouse or the keyboard moved in the last two minutes: on opening it, on coming back to it, whenever an answer ends or something starts to wait, and when a `notify_user` call and then its result appear in the running answer (`notificationNews`): the middle of an answer is otherwise no news. So another chat, another page, a hidden tab or a computer nobody sits at leaves the phone to tell. A chat the person is in by voice counts as read: they hear the answer. With a `workflow_id` it takes back what is still pending of **any** run of that workflow (`seen_workflow`), whichever run the page shows, and nothing else. The web's workflow page says it by the same rules (`useWorkflowOnScreen`; both stand on `useSayOnScreen`), on opening it and when the run on it, or the newest one, starts to wait or ends. The app says it for the chat in front while it is open, and besides hides by itself what it is already showing (an app from before 2026-12-31 still shows a schedule's).

An open live stream is not the sign: the web follows every running answer of the account, whichever chat is in front. An answer to a question drops its row too (`no_longer_waiting`).

### Taking a question back

A question that was sent already stands on every phone of the person, also after it was answered on one of them. So whatever ends the wait, an answer or an approval from anywhere, Stop, the end of the run, its deletion, writes one `withdraw` row for it, sent by the same loop.

| Key fact | Value |
| --- | --- |
| The message | Silent, data only: `{"type": "withdraw", "tag": "<the question's tag>"}`. The app removes the notification with that tag |
| To whom | Only the phones that took the question **and** said `withdraws` (`notifications.shown.phones`). An app from before would show the silent message as an empty notification while it is open |
| The question's tag | On such a phone its own, `<conversation or workflow id>:<row id>`. So a withdrawal that arrives late, even after the run has stopped again, cannot take off the next question or "Your answer is ready" |
| How often | Once for each question (`dedup_key` `withdraw:<row id>`); never for one that was not sent |
| Priority | Normal: Google keeps high for what shows something. A phone that sleeps takes it off when it wakes. Kept for 24 hours, like the question |
| Answered while it was being sent | The row ends as `sent` and is withdrawn at once (`_told`) |

On an app from before, the question keeps the tag of its chat or workflow and stays until the next news takes its place.

## Phase 4: Sending

Every replica runs the loop, and the claim (`FOR UPDATE SKIP LOCKED`, then a 60-second lease) gives each row to one. Google's answer decides:

| Google says | Then |
| --- | --- |
| Accepted | `sent` |
| The address is gone (`UNREGISTERED`, `SENDER_ID_MISMATCH`) | The address is deleted, the other phones are still told |
| Busy or away | Again later, at most 6 times |
| The message is wrong | `failed`, not repeated, the address stays |

A notification that reached one phone is not sent again for the others, which would ring twice; a withdrawal is, until each phone took it. What is older than 24 hours is dropped. Rows are deleted after 30 days.

**What it shows** (`engine/notifications/texts.py`): the conversation's title, or the workflow's or the schedule's name, and under it a fixed sentence in the phone's language, or the agent's own text (`from_agent`), as it wrote it. That text is the only thing said in a chat that ever leaves with a notification; it passes through Google and shows on a locked screen, which is the owner's choice (2026-12-31), and the tool tells the agent never to put codes, passwords or sensitive details in it. The title shows on a locked screen and passes through Google; that is the owner's choice (2026-12-26). It is read when the message leaves, cut to 80 characters and never stored in the row. A private chat, one without a title, or one still under the first words of its first message shows "magenticX", and so does a schedule without a name: its instructions are the person's words. A deleted chat, run or schedule is not told. Its `data` holds only `kind`, `targetKind` (`run`, `task`, `workflow`, `schedule`), `targetId`, `conversationId` or `workflowId`, `scheduleId` when a schedule wrote in that chat or could not start (then there is no `conversationId`), and `tag`, for the tap and for replacing the one before. The tag is the chat's, the workflow's or, for one that could not start, the schedule's id, so its latest news takes the place of the one before; an agent's own message has a tag of its own (`<conversation id>:<row id>`), or "Your answer is ready" would wipe it a moment later, and so has a question on a phone that can take it off again. All start with the id of the chat or the workflow, so the app can clear them when that is opened. The Android channel is `conversations`, made by the app.

## Phase 5: The key

Google wants a token, and the token request is a JWT signed (RS256) by the service account's key. The bridge signs it with the same signers as the session tokens (`core/vendors/signing/`), on **a key of its own**: `FCM_PRIVATE_KEY` locally, an HSM key named by `FCM_KMS_KEY_ID` and `FCM_KMS_KEY_VERSION` on Dennis. The token serves its hour. Without `FCM_SERVICE_ACCOUNT` notifications are off and nothing is written; with half a setup the bridge refuses to start.

---

## Sharp Edges and Operational Notes

- **At least once.** A bridge that dies between Google's yes and the commit sends again after the lease; the message's `tag` makes the second replace the first. A question answered within that minute is not taken off: nothing says that it was sent.
- **The switches have their own route**, outside the full-replace `PUT /v1/preferences`: an older app that saves its preferences would otherwise put them back. `PUT /v1/notifications/{user}` changes only what it is given.
- **Seen is the screen's word.** A call that fails costs one notification too many, never one too few. The web says it twice, two seconds apart: a question reaches the screen a moment before its row is saved.
- **A title can be the person's own words.** When no model wrote one, a chat's title is the start of its first message (`_preview`). The sender compares the two and shows "magenticX" instead. A name the person gave themself does show.
- **No phone in the logs.** Events carry ids and Google's error code, never the address.

---

## File Map

| Concern | File | Key symbols |
| --- | --- | --- |
| What is queued | `magenticx/dialogue_bridge/engine/notifications/produce.py` | `notify`, `notify_run_ended`, `notify_run_waiting`, `notify_run_given_up`, `notify_schedule_not_started`, `notify_workflow_run`, `no_longer_waiting`, `conversation_deleted`, `withdraw` |
| An agent's own notification | `engine/notifications/from_agent.py`, `router/internal/conversations.py`, `magenticx/agents/harness/tools/notify_user/tool.py` | `notify_from_agent`, `may_notify_user`, `MAX_PER_ANSWER`, `build_notify_user_tool` |
| Seen on the screen | `magenticx/agentic_ui/src/shared/hooks/useSayOnScreen.ts`, `features/chat/hooks/useSeenOnScreen.ts`, `features/workflows/hooks/useWorkflowOnScreen.ts`, `router/account/notifications.py`, `produce.py` | `markConversationSeen`, `markWorkflowSeen`, `notificationNews` (`features/chat/lib/notifyUser.ts`), `post_seen`, `seen`, `seen_workflow` |
| The loop | `engine/notifications/sender.py` | `run_notification_sender`, `send_due`, `prune` |
| The sentences | `engine/notifications/texts.py` | `TEXTS`, `WORKFLOW_TEXTS`, `SCHEDULE_TEXTS`, `text_of`, `title_of`, `agent_text` |
| Phones and choices | `engine/notifications/phones.py`, `router/account/notifications.py` | `keep_address`, `load_settings`, `save_settings` |
| Google | `core/vendors/push/` | `FcmSender`, `PushMessage`, `PushWithdrawal`, `build_push_sender` |
| Tables | `core/database/models.py`, migrations `0092_push_notifications`, `0105_notify_user`, `0110_withdraw_notifications` | `PushDeviceTable`, `NotificationTable` |
| Web page | `magenticx/agentic_ui/src/features/settings/components/profile_parts/NotificationsTab.tsx` | `useNotificationSettings` |
| Notify me | `features/automations/components/automations_parts/ScheduleForm.tsx`, `features/workflows/…/WorkflowSettingsWizard.tsx` | |
| Tests | `tests/dialogue_bridge/inference/test_notifications.py`, `automation/test_scheduled_task_runs.py`, `core/test_push_fcm.py`, `tests/agents/test_notify_user_tool.py`, `tests/agentic_ui/notification-settings.test.tsx`, `seen-on-screen.test.ts`, `notify-user.test.tsx` | |
