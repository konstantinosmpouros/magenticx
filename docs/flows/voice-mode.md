# Voice Mode

The platform has three audio features that share infrastructure: **dictation** (speech-to-text for composing messages), **read-aloud** (text-to-speech playback of AI responses), and **voice mode** (a spoken conversation with the agent). All three funnel through the dialogue bridge and then to the agents service, which makes the provider calls on the user's own OpenAI key.

> **Voice mode runs the real agent** (see [Voice mode: the agent, spoken](#voice-mode-the-agent-spoken) right below). Every spoken turn is an ordinary message of the conversation, answered by the agent with its tools, memory, skills and approvals, and the answer is read out as it streams. It replaced an OpenAI Realtime session that answered on its own, with nothing saved; that session and its routes are gone.

> **Voice mode is URL-less.** It is in-component session state (`useChatVoiceMode`) layered over whatever conversation is current — it never has its own route. Any navigation (selecting another conversation, New chat, or opening the `/automations` page) **force-closes** the session, so the microphone is always released rather than left running behind another view. See the routing model in [conversation-management.md](conversation-management.md).

---

## Voice mode: the agent, spoken

```mermaid
sequenceDiagram
    participant B as Browser (useVoiceAgentSession)
    participant Br as dialogue_bridge
    participant A as agents service
    participant O as OpenAI

    B->>B: microphone → turn detector (loudness): a turn starts, a pause ends it
    B->>Br: POST /v1/voice/agent/{uid}/transcribe (16 kHz WAV, conversationId, browserLanguages)
    Br->>Br: likely languages (conversation script, the user's other recent conversations, browser) → hint + codes
    Br->>A: POST /dictate/transcribe (+ prompt "The speaker speaks Greek or English.")
    A->>O: audio.transcriptions (gpt-transcribe, prompt + languages)
    O-->>B: the turn's text (via agents, bridge)
    B->>Br: the chat's own send (handleSendMessage(text)) → an ordinary run
    Note over Br,A: the agent answers with tools, memory, approvals; saved like any turn,<br/>and the run goes on on the server if the tab closes
    Br-->>B: the run streams into the chat (AG-UI)
    loop as the answer streams
        B->>Br: POST /v1/voice/agent/{uid}/speak (a sentence or a few)
        Br->>Br: speakable(): no address, citation marker or Markdown read out
        Br->>A: POST /speech/read-aloud
        A->>O: TTS (gpt-4o-mini-tts-2025-12-15, instructions)
        O-->>B: audio/mpeg, played in order
    end
```

**The browser listens** (`features/voice/hooks/useVoiceAgentSession.ts`, `features/voice/lib/voiceTurns.ts`). The microphone (echo cancellation, noise suppression on) feeds a `ScriptProcessorNode`; each frame's loudness goes to `createTurnDetector`: an adaptive noise floor, ~150 ms of speech to start a turn, a ~0.7 s pause to end it, a turn under ~0.35 s discarded (a click), a turn of 60 s ended anyway. A few frames before the start are kept, so the first syllable is not cut. While an answer plays the bar is 2.5× higher, so what echo cancellation leaves of the speakers does not count as the user. The turn goes to the bridge as a 16 kHz mono WAV (`encodeWav`).

**The turn is a message.** `useChatWorkspace` gives voice mode `handleSendMessage(text)` — the composer's own send path with the text in place of the draft (the draft, command and attachments are left alone) — so the turn branches or starts a new conversation exactly as a typed one would, and the agent the composer shows answers it. A spoken turn runs with **reasoning off** (`effort: "none"`, `VOICE_EFFORT`; a model without it runs on its lowest level) so the answer starts quickly. A new conversation's title is written in the background, so the first answer does not wait for it. The conversation voice mode creates on "/" being put in the URL (`/c/<id>`) is not a navigation away: voice mode stays on. The provider gate applies as for typing (`runBlockedReason`), plus OpenAI for the voice itself.

**The answer is spoken as it streams.** Voice mode follows the conversation's run (`getRunForConversation`): `answerText()` is the main agent's own text, block after block (tool and sub-agent output is not read; the notes between steps are — "let me look that up" is what a person would say). `nextSpokenPieces()` takes the first sentence as soon as it is complete (or, for the first piece only, a clause of 24+ characters up to a comma), then pieces of ~180–500 characters at sentence ends (a period counts only before a space, so a streaming "3." is not cut from "3.14"), and the rest when the run ends. A run leaves the run map the moment it ends, so its end is noticed by its absence and the last words are read from the message it was saved as (`assistantMessageId`). A turn whose run never appears listens again after 20 s. Each piece's audio is fetched as soon as it is queued, while the one before plays. An answer is spoken up to 1,500 characters, then "the rest of the answer is in the chat". A pending approval is announced ("I need your approval to continue — check the card in the chat"), in Greek after a Greek turn.

**Speaking over the answer** stops the audio, drops the queued pieces and stops the run (`handleStopStreaming`); the new turn is heard as usual. A new turn while the agent is still working on the last one (nothing spoken yet) replaces it the same way: that run stops and the new turn is sent. **Mute** stops listening; the answer still plays.

**The voice is a Realtime model that only reads** (`features/voice/lib/realtimeSpeaker.ts`). One WebRTC session per voice session with `gpt-realtime-2.1-mini` (`REALTIME_SPEAKER_MODEL`), used only as a reader: the browser's offer goes to `POST /v1/voice/agent/{uid}/speaker` → agents `POST /voice/speaker-session` → OpenAI's `/v1/realtime/calls` on the user's own key (the key never reaches the browser); the audio then flows OpenAI → browser, streamed as it is made, so the first words are heard well before a whole piece could be synthesised. The session never listens (the browser sends silence; no turn detection) and keeps no conversation: each piece is an out-of-band `response.create` with `conversation: "none"` and the piece as its only input, read word for word in a warm conversational voice by the session's instructions (`REALTIME_SPEAKER_INSTRUCTIONS`). The text is made speakable in the browser first (`speakableText`, the bridge's `speakable` ported). One response at a time; the next piece is sent when the last is done, while its audio still plays. Speaking over it sends `response.cancel` + `output_audio_buffer.clear`.

**Fallback.** If the realtime voice cannot connect, or fails mid-session, voice mode says so once and the standard voice speaks instead: each piece through `POST /v1/voice/agent/{uid}/speak` (the Speech API, `READ_ALOUD_MODEL` with `READ_ALOUD_INSTRUCTIONS`, the same model as the messages' Read aloud), its whole audio fetched, then played.

**Warm MCP sessions.** As voice mode starts, the UI calls `POST /v1/inference/runs/{user_id}/warm` (also called when a conversation opens, see `mcp-servers.md`): the user's MCP sessions open while the microphone does, so the first spoken turn does not wait for them.

**Limits** (see also Limits below): the session closes after 3 minutes nobody speaks in (a long turn restarts the clock every few seconds) and ends at 30 minutes with a notice a minute before; a typed message is cut at 4,000 characters; the bridge caps a spoken piece at `VOICE_SPEAK_MAX_CHARS` (600) and both routes share the `voice-turn` rate limit (`VOICE_TURN_RATE_LIMIT_*`, 120 a minute per user).

| Route | What |
| --- | --- |
| `POST /v1/voice/agent/{user_id}/transcribe` | multipart `audio` (any `audio/*`, the dictation size cap), optional `conversationId` (must be the user's) and `browserLanguages` (comma-separated, ≤ 8) → `{text}` |
| `POST /v1/voice/agent/{user_id}/speaker` | The realtime voice: `{sdp (≤ 20,000), voice?}` (the browser's WebRTC offer) → `{sdp, model, voice}` (OpenAI's answer); not retried (each try would open a paid session) |
| `POST /v1/voice/agent/{user_id}/speak` | (the fallback voice) `{text (≤ 600 after the schema's 4,000), voice?}` → `audio/mpeg`; 400 when nothing speakable is left, 413 over the limit |

---

## Services Involved

```mermaid
flowchart LR
    Browser["Browser<br/>MediaDevices / Web Audio"]
    Bridge["dialogue_bridge<br/>(:8002)"]
    Agents["agents service<br/>(:8001)"]
    OpenAI["OpenAI<br/>speech-to-text / TTS"]

    Browser -->|"FormData audio blob"| Bridge
    Bridge -->|"POST /dictate/transcribe"| Agents
    Agents -->|"Whisper API"| OpenAI

    Browser -->|"POST /speech/read-aloud"| Bridge
    Bridge -->|"POST /speech/read-aloud"| Agents
    Agents -->|"TTS API"| OpenAI
    OpenAI -->|"MP3 stream"| Agents
    Agents -->|"StreamingResponse"| Bridge
    Bridge -->|"audio Blob"| Browser

    Browser -->|"a spoken turn (WAV)"| Bridge
    Bridge -->|"POST /dictate/transcribe + language hint"| Agents
    Browser -->|"POST /voice/agent/…/speak"| Bridge
```

---

## Phase 1 — Dictation (Speech-to-Text)

Dictation converts a short audio recording into text that is inserted into the message composer. The browser records a blob, sends it to the bridge, and receives a plain text string back.

```mermaid
flowchart TD
    A["User holds record button"] --> B["Browser captures audio blob"]
    B --> C["POST /api/v1/speech/dictation/{userId}<br/>FormData {audio: Blob}"]
    C --> D["Bridge: proxy to agents<br/>POST /dictate/transcribe"]
    D --> E["Agents: OpenAI Whisper<br/>audio.transcriptions.create()"]
    E --> F["TranscriptionResponse {text}"]
    F --> G["DictationResponse {text}"]
    G --> H["Frontend: append transcript to currentMessage"]
    H --> I["Focus textarea"]
```

**Bridge endpoint:** `POST /v1/speech/dictation/{user_id}` — reads multipart audio, proxies with a 120 s read timeout (Whisper can be slow for longer recordings), returns `DictationResponse { text }`.

**Agents endpoint:** `POST /dictate/transcribe` (requires `require_internal_caller()`) — reads the file bytes, calls `sdk_client(key).audio.transcriptions.create(model=settings.runtime_models.dictation)` (`harness/models/providers/openai.py`, one client per request on the caller's `openai` key from `X-Provider-Credentials`), returns `TranscriptionResponse { text }`.

**Frontend:** `handleDictationSubmit(audioBlob)` calls `transcribeDictation(userId, audioBlob, filename)`, trims the transcript, then calls the normal `handleSendMessage()` flow. Dictation is therefore a voice-entry shortcut for the text composer — it does not bypass the inference pipeline.

`DictationStatus` states: `"idle"` → `"submitting"` → `"idle"` (or error toast on failure).

---

## Phase 2 — Read-Aloud (Text-to-Speech)

Read-aloud converts an AI message's text content into streamed MP3 audio. A preview endpoint exists for testing a voice without selecting a real message.

```mermaid
flowchart TD
    A["User clicks play on AI message"] --> B["POST /api/v1/speech/read-aloud<br/>/{userId}/{conversationId}/{messageId}"]
    B --> C["Bridge: validate user owns conversation<br/>validate message.sender == 'ai'"]
    C --> D["Load user voice preference<br/>from UserPreferencesTable"]
    D --> E["Agents: POST /speech/read-aloud<br/>{text, voice}"]
    E --> F["OpenAI TTS audio.speech.create()"]
    F --> G["StreamingResponse audio/mpeg"]
    G --> H["Bridge streams to browser"]
    H --> I["Browser: Blob URL → Audio.play()"]
```

**Bridge endpoint:** `POST /v1/speech/read-aloud/{user_id}/{conversation_id}/{message_id}` — validates that the message exists and `sender == "ai"`, loads `user.preferences.voice_mode_voice`, proxies to agents, streams back with `Content-Disposition: inline; filename="read-aloud.mp3"`.

**What is read** (`engine/inference/spoken_answer.py`): the answer as the chat shows it, not all of `messages.content`. `answer_text` takes the top-level text after the run's last step (a thought or a tool call) from `messages.raw_events` — the same split as the chat's "Worked for …" row (`splitWorkedBlocks`), so the progress notes the agent wrote between steps are not read; a plain reply is all its text, and a row without events falls back to `content`. `speakable` then removes every address: a link reads as its text, an image as its description, and bare URLs, `<…>` autolinks, citation markers (`[src:…]`) and Markdown marks are dropped.

**Bridge endpoint (preview):** `POST /v1/speech/read-aloud-preview/{user_id}` — accepts `{ voice, text }` (text max 120 chars, default `"Hey! I am your AI speaker."`). Used by the voice selector UI to play a short sample without a real conversation.

**Agents endpoint:** `POST /speech/read-aloud` — strips and normalizes the voice string, calls `sdk_client(key).audio.speech.create()` on the caller's `openai` key with the model from `settings.runtime_models.read_aloud` (`READ_ALOUD_MODEL`), returns a `StreamingResponse` with audio bytes.

**Frontend:** `generateMessageReadAloudAudio(userId, conversationId, messageId)` returns a `Blob`. `generateReadAloudPreviewAudio(userId, voice, text?)` also returns a `Blob`. Both are played via a temporary `Audio` element created by the UI.

---

## Voice Preference Resolution

`preferred_realtime_voice(db, user_id, requested_voice)` — returns the requested voice (normalized), else the stored preference from `UserPreferencesTable.voice_mode_voice`, else the settings default.

`normalize_realtime_voice(voice)` — lowercases and validates against `settings.voice.supported_realtime_voices`. Falls back to `settings.voice.default_realtime_voice` on invalid input.

---

## The voice body

```mermaid
stateDiagram-v2
    [*] --> closed
    closed --> connecting : start()
    connecting --> listening : microphone open
    connecting --> error : no microphone / failure
    listening --> thinking : a turn ends (transcribing, the run starting)
    thinking --> speaking : the first piece of the answer plays
    speaking --> listening : the answer is over
    speaking --> listening : spoken over / interrupt()
    listening --> muted : toggleMute()
    muted --> listening : toggleMute()
    listening --> closed : close() / 3 idle minutes / 30 minutes
    muted --> closed : close()
    error --> closed : close()
```

### Two faces: Voice and Avatar

The voice button always opens the same session. A **Voice / Avatar** switch at the top of the conversation area (`VoiceFaceSwitch`, in `ChatView`) changes only what the user sees while they talk: the session, the microphone, the run and the voice bar go on untouched. The choice is kept in this browser (`mx_voice_face`, `voiceFaceStorage.ts`) and the next session opens on it.

### The voice body: the avatar

`VoiceAvatarBody` shows a 3D character in its own space (`features/avatar`, see [frontend-architecture.md § The avatar](../development/frontend-architecture.md#the-avatar)). The space fills the area below the header and goes on behind the voice bar; it is told how much the bar covers, so the character stands above it. What the session tells it:

| From the session | What the avatar does |
| --- | --- |
| `status`, `muted` (`avatarStateForVoice()`) | connecting: wakes up · listening: comes to the front and listens · thinking · speaking · error: sad · muted: left to itself (it strolls, sits, plays) |
| the live level (`useVoiceLevel`'s `onLevel`) | its mouth, eyes or orb follow the reply; its ears the microphone |
| `readCaption()` (`useSpokenCaption`) | the words being said, a line or two at a time, in a cloud over its head |
| `heard` | what the user last said, shown while it answers |

**The words follow the voice by time.** Neither voice says where in the text it is, so `createCaptionTrack()` (`features/voice/lib/captions.ts`) works it out: each piece starts when its sound does and its letters are spread over its length. That length is the audio file's (standard voice) or the realtime model's own count of audio tokens in `response.done` (one token is 50 ms); until it is known, a usual reading speed stands in, and a length that cannot be right is ignored. The cloud is hidden from screen readers: the answer is already spoken and written in the chat.

The space and three.js are a chunk of their own (about 230 KB compressed), asked for when the pointer reaches the switch, or when a session opens on the avatar. If it cannot load, that section says so and offers to try again; the call goes on. (Chromium remembers a script that failed until the page is reloaded, so there only a reload helps.) Without WebGL a picture of the character stands in; under reduced motion it holds still.

### The voice body: the pet

On the Voice face, the conversation area shows `VoiceModeBody`: the assistant's pet (`shared/ui/companion.tsx`, the Fluid Orb with a face, its liquid calmed behind the face) with its halo, then its name (Orbi, `PET_NAME`), the status, the agent's name and its description.

| Session | Pet state | What it does |
| --- | --- | --- |
| `connecting` | `waking` | drowsy eyes opening, a stretch, signal arcs lighting up over its head |
| `connecting` → `listening` | `happy` for 1.4 s | a cheer (hop, smiling eyes, sparkles) so the user sees it is ready |
| `listening` | `listening` | leans in with wide eyes; sound arcs and a ring breathe out |
| `thinking` | `thinking` | head tilted, eyes up and narrowed, a thought bubble, the halo pulsing |
| `speaking` | `speaking` | the mouth talks, the liquid churns, the halo swells, in the voice's own way (below) |
| `muted` | `muted` | awake and attentive, its mouth zipped; a mic-off sign |
| `error` | `sad` | drooping eyes and brows, a frown, slumped; a little rain cloud |

The mapping is `petStateForVoice()` (`features/voice/lib/voicePet.ts`).

**Each voice talks its own way.** `VoiceModeBody` passes the chosen voice (`voiceModeVoice`) to the pet, and the status pill reads "Speaking · <voice>". While speaking (`styles/companion.css` § Voices):

| Voice | Character | The pet |
| --- | --- | --- |
| Alloy | Balanced | the default |
| Ash | Clear | upright, crisp quick nods, focused eyes |
| Ballad | Warm | sways like a song, soft half-closed eyes, blush, music notes |
| Cedar | Rich | slow deep nods, relaxed eyes, low and steady |
| Coral | Bright | bouncy little hops, wide eyes, sparkles |
| Echo | Deep | slow nods, rings rippling out from the body |
| Marin | Natural | a gentle sway |
| Sage | Calm | serene closed smiling eyes, barely moving |
| Shimmer | Light | floats high, light twinkling around it |
| Verse | Expressive | big head tilts, lively nods, wide eyes |

**It reacts to the voices.** `useVoiceAgentSession` exposes the two live streams (`micStream`, the user's microphone; `replyStream`, the reply's voice). `useVoiceLevel` feeds each to a WebAudio analyser **on the device only**: nothing is recorded, sent or routed to the speakers. Every animation frame it writes the eased level (0..1) to `--voice-level` on the pet's wrapper, without a React render:

- while `speaking`, the reply's level opens the mouth (it closes to a line between words);
- while `listening`, the microphone's level makes the sound arcs reach out;
- in both, the body and its halo swell with it.

Under reduced motion, or without WebAudio, there is no live level, and the pet keeps its own still or looping cues.

**`interrupt()`** — sends `{ type: "response.cancel" }` over the data channel, asking OpenAI to stop the current response mid-speech. Status returns to `"listening"` or `"muted"`.

**`sendText(text)`** — sends a `conversation.item.create` followed by `response.create` over the data channel, setting status to `"thinking"`. Used when the user types a message while in voice mode.

**`toggleMute()`** — disables or enables all local `MediaStreamTrack` objects. OpenAI continues receiving the audio stream, but silence causes server VAD not to fire turn-detection events.

---

## Limits

| Where | Limit | Why |
| --- | --- | --- |
| Browser (`VOICE_IDLE_MS`) | A session nobody speaks in — no speech, no answer, no typed message — closes after **3 minutes**, with a toast (a long turn restarts the clock every few seconds) | A forgotten tab kept the microphone open |
| Browser (`VOICE_SESSION_MAX_MS`) | A session ends after **30 minutes**, with a notice a minute before; start it again to go on | Bounds one session |
| Browser (`VOICE_TEXT_MAX_CHARS`) | A message typed in voice mode is cut at **4,000** characters | Bounded like any input |
| Browser (`SPOKEN_BUDGET`) | An answer is spoken up to **1,500** characters, then "the rest of the answer is in the chat" | Long answers belong on screen |
| Browser (turn detector) | A turn of **60 s** is ended anyway; one under ~0.35 s is discarded | Bounds an upload; ignores clicks |
| Bridge (`VOICE_SPEAK_MAX_CHARS`) | A spoken piece ≤ **600** characters (413 above) | Each is a paid TTS call |
| Bridge (dictation cap) | A turn's audio ≤ `SPEECH_DICTATION_MAX_BYTES` (25 MB), `audio/*` only | Same cap as dictation |
| Bridge (`VOICE_TURN_RATE_LIMIT_*`) | **120** voice calls a minute per user (transcribe + speak) | Each is a paid call |

---

## Voice Catalog

### `REALTIME_VOICES` (voice mode and read-aloud)

| ID | Label | Description | Gender |
| --- | --- | --- | --- |
| `alloy` | Alloy | Balanced | Male |
| `ash` | Ash | Clear | Male |
| `ballad` | Ballad | Warm | Male |
| `cedar` | Cedar | Rich | Male |
| `coral` | Coral | Bright | Female |
| `echo` | Echo | Deep | Male |
| `marin` | Marin | Natural | Female |
| `sage` | Sage | Calm | Female |
| `shimmer` | Shimmer | Light | Female |
| `verse` | Verse | Expressive | Female |

Default: `"alloy"`. Invalid values are silently normalized to the default by both `normalizeRealtimeVoice()` (frontend) and `normalize_realtime_voice()` (backend).

> **There is no separate read-aloud voice catalog.** Read-aloud once had its own
> list and a `readAloudVoice` preference; both were collapsed into `voiceModeVoice`,
> and the bridge resolves the TTS voice server-side through the realtime allow-list
> above (`normalize_realtime_voice`). The single picker in Settings → Voice drives
> live voice mode and read-aloud alike — its per-voice preview button even calls the
> read-aloud endpoint. An earlier revision of this doc described a `READ_ALOUD_VOICES`
> superset containing `fable`/`nova`/`onyx`; that constant had already been orphaned
> when this page was written and has since been deleted.

### Languages

There is no language setting. `LANGUAGE_NAMES` in `engine/inference/voice_languages.py` lists the 18 languages voice mode knows by name (ISO 639-1 code → English name); each turn's transcription is hinted with the one or two of them the user likely speaks: the open conversation's script first, then the last-message previews of the user's 8 latest conversations (`recent_history_texts`, so someone who writes Greek elsewhere is heard in Greek in a new or Latin-only conversation, whatever the browser says), then the browser's languages, then `VOICE_MODE_DEFAULT_LANGUAGES` and English. They reach speech-to-text twice: as the `prompt` sentence and, for a `gpt-transcribe` model, as the `languages` codes. Adding one is a line in that table, plus a script pattern if it has its own script. The old `user_preferences.voice_mode_language` column was dropped by migration `0075_drop_voice_mode_language`.

**Why the languages are named, not detected freely.** Speech-to-text picking among ~100 languages from a short or noisy turn can write Greek down as Spanish (five shared vowels, a syllable-timed rhythm) — the OpenAI Realtime session voice mode used to be did, and answered in Spanish. Narrowed to "Greek or English?", the choice is easy: `transcription_prompt()` hints every turn's transcription with the likely languages (`"The speaker speaks Greek or English."`), without a `language` lock, so speech in another language is still transcribed. The agent then answers in the language of the message, as in a typed chat.

**How they are inferred** (`engine/inference/voice_languages.py`, `likely_languages()`), up to two, the most likely first:

1. The conversation's recent messages, by **script**: Greek letters → Greek, Cyrillic → Russian, kana → Japanese, and so on. A Latin-script message adds nothing — English or Spanish cannot be told apart by script, and guessing is the bug.
2. The browser's `navigator.languages` (sent as `browserLanguages`, at most 8 tags), by primary subtag (`el-GR` → `el`).
3. `VOICE_MODE_DEFAULT_LANGUAGES` (default `en`), then English as the second language for code-switching.

Only codes in `LANGUAGE_NAMES` are used: the names are interpolated into the hint, so nothing the client sends reaches it as text.

---

## The user's OpenAI key (plan 47)

Dictation, read-aloud and voice mode's hearing and speaking run on the **user's own OpenAI key**, never a shared one: OpenAI is the only provider that serves them today (§3.6). The bridge opens the key only when the user's OpenAI provider is **active** and sends it to the agents service in `X-Provider-Credentials` (`{"openai": "<key>"}`, OpenAI alone even when other providers are active). Without it the call is refused before anything is sent — `409 provider_inactive` / `provider_key_invalid` naming `openai`, or `428 provider_key_missing` — and the UI disables the microphone, the read-aloud action and voice mode with "Needs OpenAI turned on". A `401 provider_key_invalid` from the agents service marks OpenAI `broken`. See [keys-and-providers](keys-and-providers.md).

## Sharp Edges and Behavioral Notes

- **The turn detector is loudness-based.** It adapts to the room's noise floor, but a loud room or a quiet speaker may need its thresholds tuned (`createTurnDetector` options). While an answer plays it asks for 2.5× more, so what echo cancellation leaves of the speakers does not barge in.

- **The notes between the agent's steps are spoken.** `answerText()` reads every top-level content block; "let me look that up" is what a person would say. Tool and sub-agent output is not read.

- **A run started by typing while voice mode is open is not spoken.** Voice mode speaks only the run that answers its own turn (or a message typed into voice mode).

- **Voice preference is resolved per spoken piece.** Changing the voice in Settings takes effect on the next piece.

- **Read-aloud is only available for AI messages.** The bridge validates `message.sender == "ai"` before proxying to TTS. Attempting to read a user message returns a `400`.

- **The `voice_mode_voice` preference stored in the DB is not enforced to be a valid voice.** `normalize_realtime_voice()` is called on any stored value before use, so an unknown one falls back to the default.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Voice preference resolution | [magenticx/dialogue_bridge/engine/inference/voice.py](../../magenticx/dialogue_bridge/engine/inference/voice.py) | `preferred_realtime_voice()`, `normalize_realtime_voice()` |
| Likely languages | [magenticx/dialogue_bridge/engine/inference/voice_languages.py](../../magenticx/dialogue_bridge/engine/inference/voice_languages.py) | `likely_languages()`, `LANGUAGE_NAMES`, `script_language()`, `tag_language()` |
| Read-aloud endpoints (bridge) | [magenticx/dialogue_bridge/router/inference/speech.py](../../magenticx/dialogue_bridge/router/inference/speech.py) | `readMessageAloud()`, `previewReadAloudVoice()` |
| Dictation endpoint (bridge) | [magenticx/dialogue_bridge/router/inference/speech.py](../../magenticx/dialogue_bridge/router/inference/speech.py) | `transcribe_dictation()` |
| TTS endpoint (agents) | [magenticx/agents/router/voice.py](../../magenticx/agents/router/voice.py) | `generate_read_aloud_speech()` |
| Speech-to-text endpoint (agents) | [magenticx/agents/router/voice.py](../../magenticx/agents/router/voice.py) | `transcribe_audio()` (takes voice mode's `prompt` hint) |
| Voice mode hook | [magenticx/agentic_ui/src/features/voice/hooks/useVoiceAgentSession.ts](../../magenticx/agentic_ui/src/features/voice/hooks/useVoiceAgentSession.ts) | `start()`, `close()`, `toggleMute()`, `interrupt()`, `sendText()`: listening, the turn as a message, the answer spoken |
| Voice mode's pure pieces | [magenticx/agentic_ui/src/features/voice/lib/voiceTurns.ts](../../magenticx/agentic_ui/src/features/voice/lib/voiceTurns.ts) | `createTurnDetector()`, `encodeWav()`, `answerText()`, `nextSpokenPieces()` |
| Voice mode routes (bridge) | [magenticx/dialogue_bridge/router/inference/voice_agent.py](../../magenticx/dialogue_bridge/router/inference/voice_agent.py), [engine/inference/voice_agent.py](../../magenticx/dialogue_bridge/engine/inference/voice_agent.py) | `transcribeVoiceTurn()`, `speakVoiceAnswer()`; `transcribe_turn()`, `speak()` |
| Voice body (the pet) | [magenticx/agentic_ui/src/features/voice/components/VoiceModeBody.tsx](../../magenticx/agentic_ui/src/features/voice/components/VoiceModeBody.tsx) | `VoiceModeBody` |
| Pet state for a session status | [magenticx/agentic_ui/src/features/voice/lib/voicePet.ts](../../magenticx/agentic_ui/src/features/voice/lib/voicePet.ts) | `petStateForVoice()` |
| Voice / Avatar switch | [magenticx/agentic_ui/src/features/voice/components/VoiceFaceSwitch.tsx](../../magenticx/agentic_ui/src/features/voice/components/VoiceFaceSwitch.tsx) | `VoiceFaceSwitch`, `useVoiceFace()`, `voiceFaceStorage.ts` |
| Voice body (the avatar) | [magenticx/agentic_ui/src/features/voice/components/VoiceAvatarBody.tsx](../../magenticx/agentic_ui/src/features/voice/components/VoiceAvatarBody.tsx) | `VoiceAvatarBody`, `avatarStateForVoice()` |
| The words being said | [magenticx/agentic_ui/src/features/voice/lib/captions.ts](../../magenticx/agentic_ui/src/features/voice/lib/captions.ts) | `createCaptionTrack()`, `captionLines()` |
| Live sound level | [magenticx/agentic_ui/src/features/voice/hooks/useVoiceLevel.ts](../../magenticx/agentic_ui/src/features/voice/hooks/useVoiceLevel.ts) | `useVoiceLevel()` |
| Voice mode chat hook | [magenticx/agentic_ui/src/features/voice/hooks/useChatVoiceMode.ts](../../magenticx/agentic_ui/src/features/voice/hooks/useChatVoiceMode.ts) | `handleStartVoiceMode()` |
| Voice mode status type | [magenticx/agentic_ui/src/shared/lib/types/](../../magenticx/agentic_ui/src/shared/lib/types/) | `VoiceModeStatus` |
| Voice catalogs | [magenticx/agentic_ui/src/shared/lib/consts/voice.ts](../../magenticx/agentic_ui/src/shared/lib/consts/voice.ts) | `REALTIME_VOICES` |
| Voice API calls | [magenticx/agentic_ui/src/shared/lib/api/](../../magenticx/agentic_ui/src/shared/lib/api/) | `transcribeVoiceTurn()`, `speakVoiceText()`, `transcribeDictation()`, `generateMessageReadAloudAudio()` |
| Voice normalization (frontend) | [magenticx/agentic_ui/src/shared/lib/api/](../../magenticx/agentic_ui/src/shared/lib/api/) | `normalizeRealtimeVoice()` |
| Voice selector component | [magenticx/agentic_ui/src/shared/ui/ai-elements/voice-selector.tsx](../../magenticx/agentic_ui/src/shared/ui/ai-elements/voice-selector.tsx) | `VoiceSelector`, `VoiceSelectorItem`, `VoiceSelectorPreview` |
