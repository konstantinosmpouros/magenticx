# Voice Mode

The platform has three distinct audio features that share infrastructure but serve different purposes: **dictation** (speech-to-text for composing messages), **read-aloud** (text-to-speech playback of AI responses), and **realtime voice** (a full-duplex WebRTC conversation with the agent using OpenAI's Realtime API). All three funnel through the dialogue bridge and then to the agents service, which holds the OpenAI API key and the actual provider calls.

> **Realtime voice is URL-less.** It is in-component session state (`useChatVoiceMode`) layered over whatever conversation is current — it never has its own route. Any navigation (selecting another conversation, New chat, or opening the `/automations` page) **force-closes** the session, so the WebRTC mic is always torn down rather than left running behind another view. See the routing model in [conversation-management.md](conversation-management.md).

---

## Services Involved

```mermaid
flowchart LR
    Browser["Browser<br/>WebRTC / MediaDevices"]
    Bridge["dialogue_bridge<br/>(:8002)"]
    Agents["agents service<br/>(:8001)"]
    OpenAI["OpenAI<br/>Whisper / TTS / Realtime"]

    Browser -->|"FormData audio blob"| Bridge
    Bridge -->|"POST /dictate/transcribe"| Agents
    Agents -->|"Whisper API"| OpenAI

    Browser -->|"POST /speech/read-aloud"| Bridge
    Bridge -->|"POST /speech/read-aloud"| Agents
    Agents -->|"TTS API"| OpenAI
    OpenAI -->|"MP3 stream"| Agents
    Agents -->|"StreamingResponse"| Bridge
    Bridge -->|"audio Blob"| Browser

    Browser -->|"SDP offer"| Bridge
    Bridge -->|"POST /realtime/session"| Agents
    Agents -->|"POST /v1/realtime/calls"| OpenAI
    OpenAI -->|"SDP answer"| Agents
    Agents -->|"SDP answer"| Bridge
    Bridge -->|"SDP answer"| Browser
    Browser <-->|"WebRTC audio + data channel"| OpenAI
```

---

## Full Sequence — Realtime Voice

```mermaid
sequenceDiagram
    participant Browser
    participant Bridge as dialogue_bridge
    participant Agents as agents service
    participant OAI as OpenAI Realtime

    Browser->>Browser: getUserMedia({audio:true})
    Browser->>Browser: new RTCPeerConnection()
    Browser->>Browser: createDataChannel("oai-events")
    Browser->>Browser: createOffer() → SDP offer

    Browser->>Bridge: POST /v1/voice/realtime/{userId}/session
    Bridge->>Bridge: normalize the voice, infer the likely languages
    Bridge->>Bridge: build_voice_instructions(agent, conversation, languages)
    Bridge->>Agents: POST /realtime/session {sdp, model, voice, instructions, metadata}
    Agents->>OAI: POST /v1/realtime/calls (multipart: SDP + session JSON)
    OAI-->>Agents: SDP answer
    Agents-->>Bridge: {sdp, model, voice}
    Bridge-->>Browser: RealtimeVoiceSessionOut {sdp, model, voice}

    Browser->>Browser: setRemoteDescription(SDP answer)
    Note over Browser,OAI: WebRTC negotiation complete — audio + data channel open

    OAI-->>Browser: speech_started → status="listening"
    OAI-->>Browser: speech_stopped → status="thinking"
    OAI-->>Browser: response.audio.delta → status="speaking"
    OAI-->>Browser: response.done → status="listening"

    Browser->>Bridge: POST /v1/voice/realtime/{userId}/conversation-event {role:"user", transcript}
    Bridge-->>Browser: {message: MessageOut, summary: ConversationSummary}

    Browser->>Bridge: POST /v1/voice/realtime/{userId}/conversation-event {role:"assistant", transcript}
    Bridge-->>Browser: {message: MessageOut, summary: ConversationSummary}

    Browser->>Bridge: POST /v1/voice/realtime/{userId}/end {conversationId}
    Bridge-->>Browser: RealtimeVoiceEndOut {summary}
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

## Phase 3 — Realtime Voice Session Setup (WebRTC)

The realtime mode establishes a full-duplex WebRTC connection between the browser and OpenAI's Realtime API. The bridge and agents service act as a one-time signalling relay — once the WebRTC connection is established, all audio and events flow directly between the browser and OpenAI.

### SDP Exchange

```mermaid
flowchart TD
    A["useRealtimeVoiceSession.start()"] --> B["getUserMedia({audio:true})"]
    B --> C["new RTCPeerConnection()"]
    C --> D["addTrack() — local audio tracks"]
    D --> E["createDataChannel('oai-events')"]
    E --> F["pc.createOffer()"]
    F --> G["pc.setLocalDescription(offer)"]
    G --> H["POST /v1/voice/realtime/{userId}/session<br/>{agentId, sdp, voice?, browserLanguages?, conversationId?}"]
    H --> I["Bridge: resolve the voice, infer the likely languages<br/>build_voice_instructions()"]
    I --> J["Agents: POST /realtime/session<br/>{sdp, model, voice, instructions, metadata}"]
    J --> K["OpenAI: POST /v1/realtime/calls<br/>multipart: SDP offer + session config JSON"]
    K --> L["SDP answer"]
    L --> M["pc.setRemoteDescription(answer)"]
    M --> N["ICE negotiation — status='connecting'"]
    N --> O["Data channel open — status='listening'"]
```

The session config POSTed to OpenAI contains:

```json
{
  "type": "realtime",
  "model": "<settings.runtime_models.realtime>",
  "instructions": "<built by build_voice_instructions()>",
  "audio": {
    "input": {
      "turn_detection": { "type": "semantic_vad", "eagerness": "auto" },
      "transcription": { "model": "<settings.runtime_models.dictation>", "prompt": "The speaker speaks Greek or English." }
    },
    "output": { "voice": "<normalized voice>" }
  }
}
```

**Semantic VAD** — OpenAI handles turn detection server-side, and ends a turn when the speaker has finished a thought rather than at the first pause, so a hesitation mid-sentence or background noise does not cut the user off. The browser streams continuous audio and receives events when speech starts and stops, without implementing silence detection itself.

### Voice Instructions

`build_voice_instructions(agent, conversation, languages)` constructs the system prompt for the realtime session:

- Agent name and description
- **The languages the user likely speaks** (one or two, inferred — there is no picker): "the user speaks Greek or English. Open the conversation in Greek. Reply in the language of the user's last utterance, as long as it is one of these. If an utterance is short or unclear, keep the language you are already speaking. Never reply in a language the user has not spoken; switch only for a full, clear sentence in another one."
- Recent conversation history — last 8 messages, each truncated to 800 characters, formatted as `"User: ..."` / `"Assistant: ..."`

**Why the languages are named, not detected freely.** OpenAI Realtime hears and answers in one step, with no separate language-identification stage. Picking among ~100 languages from a short or noisy utterance, it misheard Greek as Spanish (five shared vowels, a syllable-timed rhythm) and answered in Spanish; the old "opening language" picker could not prevent that. Narrowed to "Greek or English?", the choice is easy. `transcription_prompt()` gives the speech-to-text the same hint (`"The speaker speaks Greek or English."`) without a `language` lock, so speech in another language is still transcribed.

**How they are inferred** (`engine/inference/voice_languages.py`, `likely_languages()`), up to two, the most likely first:

1. The conversation's recent messages, by **script**: Greek letters → Greek, Cyrillic → Russian, kana → Japanese, and so on. A Latin-script message adds nothing — English or Spanish cannot be told apart by script, and guessing is the bug.
2. The browser's `navigator.languages` (sent as `browserLanguages`, at most 8 tags), by primary subtag (`el-GR` → `el`).
3. `VOICE_MODE_DEFAULT_LANGUAGES` (default `en`), then English as the second language for code-switching.

Only codes in `LANGUAGE_NAMES` are used: the names are interpolated into the instruction and the hint, so nothing the client sends reaches either as text.

This gives the realtime agent context from the ongoing conversation without the browser needing to transmit the full history over the data channel.

### Voice Preference Resolution

`preferred_realtime_voice(db, user_id, requested_voice)` — returns the requested voice (normalized), else the stored preference from `UserPreferencesTable.voice_mode_voice`, else the settings default.

`normalize_realtime_voice(voice)` — lowercases and validates against `settings.voice.supported_realtime_voices`. Falls back to `settings.voice.default_realtime_voice` on invalid input.

---

## Phase 4 — Realtime Event Loop

Once the WebRTC connection is open, all coordination happens over the `"oai-events"` data channel. The browser parses incoming JSON frames and drives `VoiceModeStatus` state transitions:

| OpenAI data channel event | Status transition |
| --- | --- |
| `input_audio_buffer.speech_started` | → `"listening"` |
| `input_audio_buffer.speech_stopped` | → `"thinking"` |
| `response.created` | → `"thinking"` |
| `response.audio.delta` or `response.output_audio.delta` | → `"speaking"` |
| `response.done` or `response.audio.done` | → `"listening"` (or `"muted"` if muted) |
| `error` | → `"error"`, sets `errorMessage` |

**Status lifecycle:**

```mermaid
stateDiagram-v2
    [*] --> closed
    closed --> connecting : start()
    connecting --> listening : data channel open
    connecting --> error : WebRTC or API failure
    listening --> thinking : speech_stopped
    thinking --> speaking : audio.delta
    speaking --> listening : response.done
    listening --> muted : toggleMute()
    muted --> listening : toggleMute()
    speaking --> listening : interrupt()
    listening --> closed : close()
    muted --> closed : close()
    error --> closed : close()
```

### The voice body: the pet

While voice mode is open, the conversation area shows `VoiceModeBody`: the assistant's pet (`shared/ui/companion.tsx`, the Fluid Orb with a face, its liquid calmed behind the face) with its halo, then the status, the agent's name and its description.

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

**It reacts to the voices.** `useRealtimeVoiceSession` exposes the two live streams (`micStream`, the user's microphone; `replyStream`, the reply's voice). `useVoiceLevel` feeds each to a WebAudio analyser **on the device only**: nothing is recorded, sent or routed to the speakers. Every animation frame it writes the eased level (0..1) to `--voice-level` on the pet's wrapper, without a React render:

- while `speaking`, the reply's level opens the mouth (it closes to a line between words);
- while `listening`, the microphone's level makes the sound arcs reach out;
- in both, the body and its halo swell with it.

Under reduced motion, or without WebAudio, there is no live level, and the pet keeps its own still or looping cues.

**`interrupt()`** — sends `{ type: "response.cancel" }` over the data channel, asking OpenAI to stop the current response mid-speech. Status returns to `"listening"` or `"muted"`.

**`sendText(text)`** — sends a `conversation.item.create` followed by `response.create` over the data channel, setting status to `"thinking"`. Used when the user types a message while in voice mode.

**`toggleMute()`** — disables or enables all local `MediaStreamTrack` objects. OpenAI continues receiving the audio stream, but silence causes server VAD not to fire turn-detection events.

---

## Phase 5 — Transcript Persistence

OpenAI generates server-side transcripts of both the user's speech and the assistant's responses, and they arrive over the data channel. **Today the UI does not persist them**: `useRealtimeVoiceSession` never calls the two routes below, so a voice session leaves nothing in the conversation (it only *reads* it, as context — see Voice Instructions). The routes stay bounded and ready for the voice pipeline that runs the real agent and saves turns server-side (the voice plan's Phase 2).

**`persistRealtimeVoiceConversationEvent(userId, payload)`** — `POST /v1/voice/realtime/{userId}/conversation-event`:

| Field | Type | Notes |
| --- | --- | --- |
| `conversationId` | `str` | Target conversation |
| `role` | `"user"` or `"assistant"` | Maps to `sender` on `MessageTable` |
| `transcript` | `str` (1–20,000 chars) | Becomes `content` on the message row |
| `itemId` | `str?` (≤ 128) | OpenAI item ID for correlation |
| `responseId` | `str?` (≤ 128) | OpenAI response ID for correlation |
| `rawEvent` | `dict?` (≤ 16 KB serialised) | Full OpenAI event stored in `raw_events` |

The bridge creates a `MessageTable` row with `type="audio"` and returns `{ message: MessageOut, summary: ConversationSummary }`. The UI updates the conversation sidebar without a separate fetch.

Realtime voice conversations are not subject to the inference run machinery — there is no `streaming_*` lifecycle on the AI message row, no `InferenceRunManager` task, no Redis event stream, and no AG-UI event stream. Voice messages are complete turns written after the fact from OpenAI transcripts.

---

## Phase 6 — Session End

`POST /v1/voice/realtime/{user_id}/end { conversationId }` — the bridge refreshes the conversation from the DB and returns a final `ConversationSummary`. No server-side session is closed; the bridge has no record of the ongoing WebRTC call.

The `close()` call in `useRealtimeVoiceSession` does all cleanup client-side:

1. Close the `"oai-events"` data channel.
2. Close the `RTCPeerConnection`.
3. Stop all local `MediaStreamTrack` objects.
4. Pause and remove the remote `HTMLAudioElement`.
5. Set status → `"closed"`, clear `errorMessage`, reset `muted = false`.

### Limits

Voice audio goes straight from the browser to OpenAI over WebRTC, on the user's own key, so nothing on our side sees the stream to stop it. Each limit sits where it can act:

| Where | Limit | Why |
| --- | --- | --- |
| Browser (`VOICE_IDLE_MS`) | A session nobody speaks in — no speech, no reply, no typed message — closes after **3 minutes**, with a toast | A forgotten tab kept a paid session and the microphone open |
| Browser (`VOICE_SESSION_MAX_MS`) | A session ends after **30 minutes**, with a notice a minute before; start it again to go on | Bounds one session's cost; OpenAI's own cap is longer |
| Browser (`VOICE_TEXT_MAX_CHARS`) | A message typed in voice mode is cut at **4,000** characters | It goes to OpenAI as is |
| Bridge (`RealtimeVoiceSessionIn`) | `sdp` ≤ 20,000 chars, ids ≤ 128 / 64, `voice` ≤ 32, `browserLanguages` ≤ 8 tags of ≤ 35 | Refused before the paid session is created |
| Bridge (`build_voice_instructions`) | Agent description ≤ 2,000 chars, the whole instruction ≤ 16,000 | Stays under the agents service's 20,000 cap, so a long agent never gets the session refused |
| Bridge (rate limit) | 15 sessions a minute per user (`VOICE_SESSION_RATE_LIMIT_*`) | Each session is a paid call |
| Agents (`REALTIME_MAX_OUTPUT_TOKENS`) | Every reply ≤ **1,024** output tokens (a minute or two of speech) | Bounds what one runaway reply costs |

The open conversation goes with the session request (`conversationId`) for its context and language. When the composer's agent is not the conversation's, the session starts **without** that history rather than being refused.

---

## Voice Catalog

### `REALTIME_VOICES` (WebRTC sessions)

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

There is no language setting. `LANGUAGE_NAMES` in `engine/inference/voice_languages.py` lists the 18 languages voice mode knows by name (ISO 639-1 code → English name); a session is told the one or two of them the user likely speaks (see Voice Instructions). Adding one is a line in that table, plus a script pattern if it has its own script.

The old `user_preferences.voice_mode_language` column was dropped by migration `0075_drop_voice_mode_language`.

---

## The user's OpenAI key (plan 47)

Dictation, read-aloud and the realtime session run on the **user's own OpenAI key**, never a shared one: OpenAI is the only provider that serves them today (§3.6). The bridge opens the key only when the user's OpenAI provider is **active** and sends it to the agents service in `X-Provider-Credentials` (`{"openai": "<key>"}`, OpenAI alone even when other providers are active). Without it the call is refused before anything is sent — `409 provider_inactive` / `provider_key_invalid` naming `openai`, or `428 provider_key_missing` — and the UI disables the microphone, the read-aloud action and voice mode with "Needs OpenAI turned on". A `401 provider_key_invalid` from the agents service marks OpenAI `broken`. See [keys-and-providers](keys-and-providers.md).

## Sharp Edges and Behavioral Notes

- **WebRTC connects directly to OpenAI, not to the bridge.** After the SDP exchange, all audio flows peer-to-peer between the browser and OpenAI. The bridge has no visibility into the audio content or data channel events. If OpenAI's Realtime API becomes unavailable, an already-established session is unaffected — the bridge is out of the loop after negotiation.

- **Transcripts must be persisted manually by the client.** The bridge has no way to intercept what is said during a realtime session. If the browser tab crashes or is closed mid-conversation, un-persisted turns are lost permanently. The UI only calls `persistRealtimeVoiceConversationEvent()` after receiving a `response.done` event with a complete transcript.

- **The realtime session is stateless on the bridge.** There is no server-side session record for an ongoing realtime call. `POST /realtime/{userId}/end` exists only to get a refreshed `ConversationSummary`; it does not close or clean up anything on the server side.

- **`build_voice_instructions()` uses at most the last 8 messages.** Context beyond 8 turns is not sent to the realtime model. A long text conversation will lose early history in voice mode even if it is present in the inference pipeline.

- **Voice preference is resolved once at session start.** If the user changes their preferred voice in settings while a realtime session is active, the change takes effect only on the next `start()` call.

- **`sendText()` in voice mode bypasses the normal inference pipeline.** Text sent over the data channel goes directly to OpenAI Realtime and is never automatically persisted as a user message. The only path from voice to the DB is through `persistRealtimeVoiceConversationEvent()`.

- **Read-aloud is only available for AI messages.** The bridge validates `message.sender == "ai"` before proxying to TTS. Attempting to read a user message returns a `400`.

- **The `voice_mode_voice` preference stored in the DB is not enforced to be a valid voice.** `normalize_realtime_voice()` must be called on any stored value before use. A value written through a path that skips normalization could silently fall back to the default at session time.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Realtime session endpoint (bridge) | [magenticx/dialogue_bridge/router/inference/voice.py](../../magenticx/dialogue_bridge/router/inference/voice.py) | `createRealtimeVoiceSession()`, `persistRealtimeVoiceConversationEvent()`, `endRealtimeVoiceSession()` |
| Voice instruction builder | [magenticx/dialogue_bridge/engine/inference/voice.py](../../magenticx/dialogue_bridge/engine/inference/voice.py) | `build_voice_instructions()`, `recent_history_for_voice_instructions()` |
| Voice preference resolution | [magenticx/dialogue_bridge/engine/inference/voice.py](../../magenticx/dialogue_bridge/engine/inference/voice.py) | `preferred_realtime_voice()`, `normalize_realtime_voice()` |
| Likely languages | [magenticx/dialogue_bridge/engine/inference/voice_languages.py](../../magenticx/dialogue_bridge/engine/inference/voice_languages.py) | `likely_languages()`, `LANGUAGE_NAMES`, `script_language()`, `tag_language()` |
| Read-aloud endpoints (bridge) | [magenticx/dialogue_bridge/router/inference/speech.py](../../magenticx/dialogue_bridge/router/inference/speech.py) | `readMessageAloud()`, `previewReadAloudVoice()` |
| Dictation endpoint (bridge) | [magenticx/dialogue_bridge/router/inference/speech.py](../../magenticx/dialogue_bridge/router/inference/speech.py) | `transcribe_dictation()` |
| Realtime session endpoint (agents) | [magenticx/agents/main.py](../../magenticx/agents/main.py) | `create_realtime_session()` |
| TTS endpoint (agents) | [magenticx/agents/main.py](../../magenticx/agents/main.py) | `generate_read_aloud_speech()` |
| Whisper endpoint (agents) | [magenticx/agents/main.py](../../magenticx/agents/main.py) | `transcribe_audio()` |
| WebRTC session hook | [magenticx/agentic_ui/src/features/voice/hooks/useRealtimeVoiceSession.ts](../../magenticx/agentic_ui/src/features/voice/hooks/useRealtimeVoiceSession.ts) | `start()`, `close()`, `toggleMute()`, `interrupt()`, `handleRealtimeEvent()` |
| Voice body (the pet) | [magenticx/agentic_ui/src/features/voice/components/VoiceModeBody.tsx](../../magenticx/agentic_ui/src/features/voice/components/VoiceModeBody.tsx) | `VoiceModeBody` |
| Pet state for a session status | [magenticx/agentic_ui/src/features/voice/lib/voicePet.ts](../../magenticx/agentic_ui/src/features/voice/lib/voicePet.ts) | `petStateForVoice()` |
| Live sound level | [magenticx/agentic_ui/src/features/voice/hooks/useVoiceLevel.ts](../../magenticx/agentic_ui/src/features/voice/hooks/useVoiceLevel.ts) | `useVoiceLevel()` |
| Voice mode chat hook | [magenticx/agentic_ui/src/features/voice/hooks/useChatVoiceMode.ts](../../magenticx/agentic_ui/src/features/voice/hooks/useChatVoiceMode.ts) | `handleStartVoiceMode()` |
| Voice mode status type | [magenticx/agentic_ui/src/shared/lib/types/](../../magenticx/agentic_ui/src/shared/lib/types/) | `VoiceModeStatus` |
| Voice catalogs | [magenticx/agentic_ui/src/shared/lib/consts/voice.ts](../../magenticx/agentic_ui/src/shared/lib/consts/voice.ts) | `REALTIME_VOICES` |
| Voice API calls | [magenticx/agentic_ui/src/shared/lib/api/](../../magenticx/agentic_ui/src/shared/lib/api/) | `createRealtimeVoiceSession()`, `persistRealtimeVoiceConversationEvent()`, `transcribeDictation()`, `generateMessageReadAloudAudio()` |
| Voice normalization (frontend) | [magenticx/agentic_ui/src/shared/lib/api/](../../magenticx/agentic_ui/src/shared/lib/api/) | `normalizeRealtimeVoice()`, `normalizeVoiceModeLanguage()` |
| Voice selector component | [magenticx/agentic_ui/src/shared/ui/ai-elements/voice-selector.tsx](../../magenticx/agentic_ui/src/shared/ui/ai-elements/voice-selector.tsx) | `VoiceSelector`, `VoiceSelectorItem`, `VoiceSelectorPreview` |
