// SkyHarnex speech-to-text — independent from OpenHarnex's chat voice
// input (which is untouched). Three backends:
// - "web":   Web Speech API (Chromium in Electron supports it where a
//            speech service is reachable; fails with a clear message).
// - "local": loopback Whisper-compatible server (user runs whisper.cpp /
//            faster-whisper server themselves; nothing leaves the machine).
// - "cloud": OpenAI-compatible /audio/transcriptions using the user's own
//            provider key from the existing vault. Explicitly opt-in only.
import type { SkySettings } from "./types";

export type SttErrorKind = "unsupported" | "denied" | "unreachable" | "empty" | "failed";

export class SttError extends Error {
  constructor(
    public kind: SttErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "SttError";
  }
}

/** Where will this audio be processed? Shown to the user before first use. */
export function sttDestination(settings: SkySettings): "device" | "browser-service" | "local-server" | "cloud" {
  switch (settings.sttBackend) {
    case "local":
      return "local-server";
    case "cloud":
      return "cloud";
    case "builtin":
      return "device";
    default:
      return "browser-service";
  }
}

// Minimal typings for the (non-standard) Web Speech API.
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
}

function webRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as Record<string, unknown>;
  const ctor = (w.SpeechRecognition ?? w.webkitSpeechRecognition) as
    | (new () => SpeechRecognitionLike)
    | undefined;
  return ctor ?? null;
}

export interface SttSession {
  stop: () => void;
  cancel: () => void;
}

/**
 * Start one push-to-talk / hands-free recognition session. Resolves with the
 * final transcript; rejects with SttError (never resolves "" silently —
 * silence is not "you said nothing").
 */
export function startWebStt(
  settings: SkySettings,
  onInterim: (text: string) => void,
): { session: SttSession; done: Promise<string> } {
  const Ctor = webRecognitionCtor();
  if (!Ctor) {
    return {
      session: { stop: () => undefined, cancel: () => undefined },
      done: Promise.reject(new SttError("unsupported", "Speech recognition is not available in this browser/Electron build. Use text input, or switch STT to a local Whisper server.")),
    };
  }
  const rec = new Ctor();
  rec.lang = settings.sttLanguage === "fa" ? "fa-IR" : settings.sttLanguage.startsWith("en") ? "en-US" : settings.sttLanguage;
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  let finalText = "";
  let stopped = false;
  const done = new Promise<string>((resolve, reject) => {
    rec.onresult = (ev) => {
      let interim = "";
      for (let i = 0; i < ev.results.length; i++) {
        const alt = ev.results[i]?.[0];
        if (alt) interim += alt.transcript;
      }
      if (interim) onInterim(interim);
      finalText = interim;
    };
    rec.onerror = (ev) => {
      const code = ev.error ?? "failed";
      if (code === "aborted") return; // settled by stop/cancel
      const kind: SttErrorKind = code === "not-allowed" || code === "service-not-allowed" ? "denied" : code === "network" ? "unreachable" : "failed";
      reject(new SttError(kind, `Speech recognition failed (${code}). Check the microphone and try again.`));
    };
    rec.onend = () => {
      if (!stopped) return;
      if (finalText.trim()) resolve(finalText.trim());
      else reject(new SttError("empty", "No speech was heard. Hold push-to-talk and speak again."));
    };
  });
  const session: SttSession = {
    stop: () => {
      stopped = true;
      try {
        rec.stop();
      } catch {
        /* already stopped */
      }
    },
    cancel: () => {
      stopped = false;
      try {
        rec.abort();
      } catch {
        /* noop */
      }
    },
  };
  try {
    rec.start();
  } catch {
    // start() throws if already running; surface as a failed session.
    session.stop();
  }
  return { session, done };
}

/** Transcribe a recorded blob via a loopback Whisper-compatible server. */
export async function transcribeLocal(
  blob: Blob,
  settings: SkySettings,
  signal?: AbortSignal,
): Promise<string> {
  const base = settings.sttLocalUrl.replace(/\/$/, "");
  const form = new FormData();
  form.append("file", blob, "audio.webm");
  form.append("model", "whisper-1");
  form.append("language", settings.sttLanguage);
  let res: Response;
  try {
    res = await fetch(`${base}/v1/audio/transcriptions`, { method: "POST", body: form, signal });
  } catch {
    throw new SttError("unreachable", `Local STT server unreachable at ${base}. Is your Whisper server running?`);
  }
  if (!res.ok) throw new SttError("failed", `Local STT returned HTTP ${res.status}.`);
  const json = (await res.json().catch(() => null)) as { text?: string } | null;
  const text = (json?.text ?? "").trim();
  if (!text) throw new SttError("empty", "The local STT returned an empty transcript.");
  return text;
}

/** Transcribe via the user's own OpenAI-compatible provider (opt-in cloud). */
export async function transcribeCloud(
  blob: Blob,
  settings: SkySettings,
  baseUrl: string,
  apiKey: string,
  signal?: AbortSignal,
): Promise<string> {
  const form = new FormData();
  form.append("file", blob, "audio.webm");
  form.append("model", settings.sttModelId || "whisper-1");
  form.append("language", settings.sttLanguage);
  let res: Response;
  try {
    res = await fetch(`${baseUrl.replace(/\/$/, "")}/audio/transcriptions`, {
      method: "POST",
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
      body: form,
      signal,
    });
  } catch {
    throw new SttError("unreachable", "Cloud STT unreachable. Check the provider and network.");
  }
  if (!res.ok) throw new SttError("failed", `Cloud STT returned HTTP ${res.status}.`);
  const json = (await res.json().catch(() => null)) as { text?: string } | null;
  const text = (json?.text ?? "").trim();
  if (!text) throw new SttError("empty", "Cloud STT returned an empty transcript.");
  return text;
}

export interface BlobSttOptions {
  /** Provider base URL for cloud transcription (OpenAI-compatible, …/v1). */
  baseUrl?: string;
  /** The user's own provider key (never logged, sent only to that provider). */
  apiKey?: string | null;
  signal?: AbortSignal;
}

/**
 * Push-to-talk for the "local" / "cloud" backends: records one clip with
 * MediaRecorder, then transcribes it via transcribeLocal / transcribeCloud.
 * session.stop() finishes the clip and submits it; session.cancel() discards
 * it (resolves "" so no task is started).
 */
export function startBlobStt(
  settings: SkySettings,
  onInterim: (text: string) => void,
  opts: BlobSttOptions = {},
): { session: SttSession; done: Promise<string> } {
  let recorder: MediaRecorder | null = null;
  let cancelled = false;

  const done = (async (): Promise<string> => {
    const canRecord =
      typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof MediaRecorder !== "undefined";
    if (!canRecord) {
      throw new SttError(
        "unsupported",
        "Audio recording is not available in this build. Use text input, or switch STT to the browser speech service.",
      );
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      throw new SttError("denied", "Microphone access was denied. Allow the microphone and try again.");
    }
    try {
      const chunks: BlobPart[] = [];
      const rec = new MediaRecorder(stream);
      recorder = rec;
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      const stopped = new Promise<void>((resolve) => {
        rec.onstop = () => resolve();
      });
      rec.start();
      if (cancelled && rec.state !== "inactive") rec.stop();
      await stopped;
      if (cancelled) return "";
      const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
      if (blob.size === 0) {
        throw new SttError("empty", "No audio was recorded. Hold push-to-talk and speak again.");
      }
      onInterim("");
      if (settings.sttBackend === "local") {
        return await transcribeLocal(blob, settings, opts.signal);
      }
      return await transcribeCloud(blob, settings, opts.baseUrl ?? "", opts.apiKey ?? "", opts.signal);
    } finally {
      recorder = null;
      stream.getTracks().forEach((tr) => tr.stop());
    }
  })();

  const session: SttSession = {
    stop: () => {
      if (cancelled) return;
      try {
        if (recorder && recorder.state !== "inactive") recorder.stop();
        else cancelled = true; // stopped before recording began — discard
      } catch {
        /* already stopped */
      }
    },
    cancel: () => {
      cancelled = true;
      try {
        if (recorder && recorder.state !== "inactive") recorder.stop();
      } catch {
        /* noop */
      }
    },
  };
  return { session, done };
}

// ── Built-in whisper (sky.8) ─────────────────────────────────────────
// Mic → AudioContext PCM16/16 kHz with a small energy VAD → the native
// helper's whisper runtime (Whisper.net / whisper.cpp). Audio never
// leaves the machine; the model is the user's own ggml file or the
// on-demand download (see SkySettingsPanel). Interim text is streamed
// to the composer as each speech segment is transcribed.

const BUILTIN_SAMPLE_RATE = 16000;
/** RMS above this (on -1..1 floats) counts as speech. */
const BUILTIN_VAD_RMS = 0.012;
/** Submit a segment after this much trailing silence (ms). */
const BUILTIN_SILENCE_MS = 700;
/** Hard cap per submitted segment (ms) so long monologues still chunk. */
const BUILTIN_MAX_SEGMENT_MS = 12000;

function f32ToPcm16Base64(input: Float32Array): string {
  const pcm = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]!));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(pcm.buffer);
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function resampleTo16k(input: Float32Array, fromRate: number): Float32Array {
  if (fromRate === BUILTIN_SAMPLE_RATE) return input;
  const ratio = fromRate / BUILTIN_SAMPLE_RATE;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = input[i0]! * (1 - frac) + input[i1]! * frac;
  }
  return out;
}

/**
 * One push-to-talk / hands-free session on the built-in whisper runtime.
 * Same contract as startWebStt / startBlobStt: resolves with the final
 * transcript, rejects with SttError.
 */
export function startBuiltinStt(
  settings: SkySettings,
  onInterim: (text: string) => void,
): { session: SttSession; done: Promise<string> } {
  let cancelled = false;
  let stopRequested = false;

  const done = (async (): Promise<string> => {
    const bridge = typeof window !== "undefined" ? window.skyDesktop : undefined;
    if (!bridge?.sttTranscribe) {
      throw new SttError(
        "unsupported",
        "Built-in voice typing needs the SkyHarnex desktop app (native helper). Use text input on the web.",
      );
    }
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      throw new SttError("unsupported", "Audio capture is not available in this build.");
    }

    // 1. Make sure the whisper model is loaded (loads once; cached after).
    if (bridge.sttLoad) {
      const loaded = await bridge.sttLoad({
        modelPath: settings.sttModelPath || undefined,
        language: settings.sttLanguage || "auto",
      });
      if (!loaded?.ok) {
        const detail = loaded?.detail ?? "";
        if (detail.includes("model-missing")) {
          throw new SttError(
            "unreachable",
            "Whisper model not found. Download it from the SkyHarnex settings (Voice section) or point the model path at your own ggml-large-v3-turbo-q5_0.bin file.",
          );
        }
        throw new SttError("failed", `Built-in voice typing could not load the model (${detail || "unknown error"}).`);
      }
    }

    // 2. Mic capture → PCM16/16 kHz with energy-VAD chunking.
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      throw new SttError("denied", "Microphone access was denied. Allow the microphone and try again.");
    }

    const AudioCtor: typeof AudioContext =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext!;
    const ctx = new AudioCtor();
    const source = ctx.createMediaStreamSource(stream);
    // ScriptProcessorNode is deprecated but universally available (incl.
    // Electron) and avoids worklet bundling in the app:// desktop shell.
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    source.connect(processor);
    processor.connect(ctx.destination);
    if (ctx.state === "suspended") await ctx.resume().catch(() => undefined);

    // Segment assembly state (16 kHz float samples).
    let speech: Float32Array[] = [];
    let speechMs = 0;
    let silenceMs = 0;
    const frameMs = (4096 / ctx.sampleRate) * 1000;
    const transcripts: string[] = [];
    let inFlight = 0;

    const submit = async (): Promise<void> => {
      if (!speech.length) return;
      const merged = new Float32Array(speech.reduce((n, a) => n + a.length, 0));
      let off = 0;
      for (const part of speech) {
        merged.set(part, off);
        off += part.length;
      }
      speech = [];
      speechMs = 0;
      silenceMs = 0;
      if (cancelled) return;
      inFlight += 1;
      try {
        const res = await bridge.sttTranscribe!({
          pcm16Base64: f32ToPcm16Base64(merged),
          language: settings.sttLanguage || "auto",
        });
        if (!res?.ok) throw new Error(res?.detail || "transcribe failed");
        const text = (res.text ?? "").trim();
        if (text) {
          transcripts.push(text);
          onInterim(transcripts.join(" "));
        }
      } catch (err) {
        // Transient chunk failures must not kill the session: keep the rest.
        if (!cancelled && !transcripts.length && stopRequested) {
          throw new SttError("failed", err instanceof Error ? err.message : "Built-in transcription failed.");
        }
      } finally {
        inFlight -= 1;
      }
    };

    const onAudio = (ev: AudioProcessingEvent) => {
      if (cancelled) return;
      const input = ev.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < input.length; i++) sum += input[i]! * input[i]!;
      const rms = Math.sqrt(sum / input.length);
      const resampled = resampleTo16k(input.slice(), ctx.sampleRate);
      if (rms >= BUILTIN_VAD_RMS) {
        speech.push(resampled);
        speechMs += frameMs;
        silenceMs = 0;
        if (speechMs >= BUILTIN_MAX_SEGMENT_MS) void submit();
      } else if (speech.length) {
        silenceMs += frameMs;
        speech.push(resampled); // keep the trailing silence in the clip
        if (silenceMs >= BUILTIN_SILENCE_MS) void submit();
      }
    };
    processor.onaudioprocess = onAudio;

    await new Promise<void>((resolve) => {
      const tick = () => {
        if (stopRequested || cancelled) resolve();
        else window.setTimeout(tick, 120);
      };
      tick();
    });

    processor.onaudioprocess = null;
    try {
      processor.disconnect();
      source.disconnect();
    } catch {
      /* noop */
    }
    await ctx.close().catch(() => undefined);
    stream.getTracks().forEach((tr) => tr.stop());
    if (cancelled) return "";

    // Flush the final tail and wait for the in-flight chunks.
    await submit();
    const waitStart = Date.now();
    while (inFlight > 0 && Date.now() - waitStart < 30000) {
      await new Promise((r) => window.setTimeout(r, 120));
    }
    const text = transcripts.join(" ").trim();
    if (text) return text;
    throw new SttError("empty", "No speech was heard. Hold push-to-talk and speak again.");
  })();

  const session: SttSession = {
    stop: () => {
      stopRequested = true;
    },
    cancel: () => {
      cancelled = true;
      stopRequested = true;
    },
  };
  return { session, done };
}
