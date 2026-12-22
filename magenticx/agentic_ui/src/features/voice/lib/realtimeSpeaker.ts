/**
 * Voice mode's voice: a Realtime model (`gpt-realtime-2.1-mini`) that only reads.
 *
 * Written here rather than taken from a library: it is a thin use of the
 * browser's own WebRTC (`RTCPeerConnection`) and OpenAI's documented event
 * protocol, and the OpenAI Agents SDK's realtime session would bring its own
 * agent loop, which is exactly what this must not have.
 *
 * The agent writes the answer; this says it. One WebRTC session per voice
 * session: the browser's offer goes to the bridge (which answers with OpenAI's
 * SDP, opened on the user's own key — the key never comes here), the model's
 * audio arrives as a remote track and plays as it is made. The model never
 * hears the user: the outgoing track is silence and the session has no turn
 * detection. Each piece of the answer is sent as an out-of-band response with
 * no conversation (`conversation: "none"`), the text as its only input, so the
 * model reads it word for word (the session's instructions) and keeps no
 * history to answer from.
 *
 * One response at a time: the next piece is sent when the last one is done,
 * while its audio still plays, so the voice runs on without gaps. Stopping
 * cancels the response and clears the audio already sent.
 */
import { i18n } from "@/shared/lib/i18n";

import { speakableText } from "./voiceTurns";

export type RealtimeSpeakerOptions = {
  /** The audio context of the voice session: the silent outgoing track comes from it. */
  context: AudioContext;
  /** Trade the browser's SDP offer for OpenAI's answer (the bridge). */
  connect: (offerSdp: string) => Promise<string>;
  /** Audio started playing. */
  onSound: () => void;
  /** One piece's audio is complete: how long it plays, in seconds, or null if the model did not say. */
  onMade: (seconds: number | null) => void;
  /** The audio made so far has all been played (more may be on its way). */
  onQuiet: () => void;
  /** Nothing is queued, being made or playing any more. */
  onIdle: () => void;
  /** The session failed (it is closed; the caller falls back or ends). */
  onError: (error: unknown) => void;
};

export type RealtimeSpeaker = {
  /** The model's audio, for the voice body's mouth. */
  stream: MediaStream;
  /** Queue one piece of the answer. */
  say: (text: string) => void;
  /** Stop speaking now and drop everything queued. */
  stop: () => void;
  /** Whether anything is queued, being made or playing. */
  busy: () => boolean;
  close: () => void;
};


/** The realtime models count the audio they speak at one token per 50 ms. */
const SECONDS_PER_AUDIO_TOKEN = 0.05;
/** How long the data channel may take to open after the answer is set. */
const OPEN_TIMEOUT_MS = 10_000;

export async function createRealtimeSpeaker(options: RealtimeSpeakerOptions): Promise<RealtimeSpeaker> {
  const { context, connect, onSound, onMade, onQuiet, onIdle, onError } = options;
  const pc = new RTCPeerConnection();
  // Silence out: a session needs an audio track, but this one never listens.
  const silence = context.createMediaStreamDestination();
  for (const track of silence.stream.getAudioTracks()) pc.addTrack(track, silence.stream);

  const player = document.createElement("audio");
  player.autoplay = true;
  player.setAttribute("playsinline", "");
  player.style.display = "none";
  document.body.appendChild(player);
  const remote = new MediaStream();
  player.srcObject = remote;
  pc.ontrack = (event) => {
    for (const track of event.streams[0]?.getAudioTracks() ?? [event.track]) remote.addTrack(track);
  };

  const channel = pc.createDataChannel("oai-events");
  const pending: string[] = [];
  let active: string | null = null;
  let sounding = false;
  let closed = false;

  const send = (event: Record<string, unknown>) => {
    if (channel.readyState === "open") channel.send(JSON.stringify(event));
  };

  const busy = () => sounding || active !== null || pending.length > 0;

  const settle = () => {
    if (!closed && !busy()) onIdle();
  };

  const pump = () => {
    if (closed || active || channel.readyState !== "open") return;
    const next = pending.shift();
    if (!next) return;
    active = next;
    send({
      type: "response.create",
      response: {
        conversation: "none",
        output_modalities: ["audio"],
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: next }] }],
      },
    });
  };

  const fail = (error: unknown) => {
    if (closed) return;
    close();
    onError(error);
  };

  channel.onopen = () => pump();
  channel.onmessage = (message) => {
    let event: {
      type?: string;
      error?: { message?: string };
      response?: { status?: string; usage?: { output_token_details?: { audio_tokens?: number } } };
    };
    try {
      event = JSON.parse(String(message.data));
    } catch {
      return;
    }
    switch (event.type) {
      case "output_audio_buffer.started":
        sounding = true;
        onSound();
        break;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        sounding = false;
        onQuiet();
        settle();
        break;
      case "response.done": {
        active = null;
        // A cancelled response says nothing about the piece after it.
        if (event.response?.status !== "cancelled") {
          const tokens = event.response?.usage?.output_token_details?.audio_tokens;
          onMade(tokens ? tokens * SECONDS_PER_AUDIO_TOKEN : null);
        }
        pump();
        settle();
        break;
      }
      case "error":
        // A cancel with nothing to cancel is harmless; anything else ends the session.
        if (!/no active response|cancel/i.test(event.error?.message ?? "")) {
          fail(new Error(event.error?.message || i18n.t("voice:errors.realtimeFailed")));
        }
        break;
      default:
        break;
    }
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "failed") fail(new Error(i18n.t("voice:errors.realtimeLostConnection")));
  };

  const close = () => {
    if (closed) return;
    closed = true;
    pending.length = 0;
    active = null;
    sounding = false;
    channel.close();
    pc.close();
    for (const track of silence.stream.getTracks()) track.stop();
    player.srcObject = null;
    player.remove();
  };

  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (!offer.sdp) throw new Error(i18n.t("voice:errors.noOffer"));
    const answer = await connect(offer.sdp);
    await pc.setRemoteDescription({ type: "answer", sdp: answer });
    await new Promise<void>((resolve, reject) => {
      if (channel.readyState === "open") {
        resolve();
        return;
      }
      const timer = window.setTimeout(() => reject(new Error(i18n.t("voice:errors.realtimeDidNotConnect"))), OPEN_TIMEOUT_MS);
      channel.addEventListener("open", () => {
        window.clearTimeout(timer);
        resolve();
      });
    });
  } catch (error) {
    close();
    throw error;
  }

  return {
    stream: remote,
    say: (text: string) => {
      const spoken = speakableText(text);
      if (closed || !spoken) return;
      pending.push(spoken);
      pump();
    },
    stop: () => {
      pending.length = 0;
      if (active) send({ type: "response.cancel" });
      active = null;
      send({ type: "output_audio_buffer.clear" });
      sounding = false;
    },
    busy,
    close,
  };
}
