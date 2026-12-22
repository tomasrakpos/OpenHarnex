// SkyHarness speech-to-text — independent from OpenHarnex's chat voice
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
