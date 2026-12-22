// SkyHarnex shared types + validated action schema.
// Only schema-validated actions ever execute; free text from the model is
// never run. Coordinates are normalized 0..1000 (resolution independent).
import { z } from "zod";

/** Agent operating modes. `guide` is the default: show, never act. */
export type SkyMode = "guide" | "dry-run" | "background" | "drive";

export type SkyStatus =
  | "idle"
  | "listening"
  | "thinking"
  | "acting"
  | "confirming"
  | "paused"
  | "stopped"
  | "done"
  | "error";

/** STT backends. `web` = Web Speech API, `local` = loopback whisper server,
 *  `cloud` = OpenAI-compatible transcription via the user's provider. */
export type SttBackend = "web" | "local" | "cloud" | "builtin";

export const SKY_ACTION_KINDS = [
  "observe",
  "click",
  "double_click",
  "right_click",
  "type",
  "key",
  "scroll",
  "drag",
  "wait",
  "open_app",
  "focus_window",
  "launch_url",
  "read_clipboard",
  "write_clipboard",
  "say",
  "done",
  "ask_user",
] as const;

export type SkyActionKind = (typeof SKY_ACTION_KINDS)[number];

const coord = z.number().min(0).max(1000);
const keyName = z.string().min(1).max(40);

export const SkyActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("observe") }),
  z.object({ kind: z.literal("click"), x: coord, y: coord, button: z.enum(["left", "right", "middle"]).optional() }),
  z.object({ kind: z.literal("double_click"), x: coord, y: coord }),
  z.object({ kind: z.literal("right_click"), x: coord, y: coord }),
  z.object({ kind: z.literal("type"), text: z.string().min(1).max(2000) }),
  z.object({ kind: z.literal("key"), keys: z.array(keyName).min(1).max(5) }),
  z.object({ kind: z.literal("scroll"), x: coord, y: coord, dx: z.number().min(-10000).max(10000), dy: z.number().min(-10000).max(10000) }),
  z.object({ kind: z.literal("drag"), x1: coord, y1: coord, x2: coord, y2: coord }),
  z.object({ kind: z.literal("wait"), ms: z.number().min(0).max(10000) }),
  z.object({ kind: z.literal("open_app"), name: z.string().min(1).max(200) }),
  z.object({ kind: z.literal("focus_window"), title: z.string().min(1).max(300) }),
  z.object({ kind: z.literal("launch_url"), url: z.string().min(1).max(2000) }),
  z.object({ kind: z.literal("read_clipboard") }),
  z.object({ kind: z.literal("write_clipboard"), text: z.string().max(10000) }),
  z.object({ kind: z.literal("say"), text: z.string().min(1).max(500) }),
  z.object({ kind: z.literal("done"), summary: z.string().max(1000) }),
  z.object({ kind: z.literal("ask_user"), question: z.string().min(1).max(1000) }),
]);

export type SkyAction = z.infer<typeof SkyActionSchema>;

/** Actions that change the outside world (safety gate input). */
export const MUTATING_KINDS: ReadonlySet<SkyActionKind> = new Set([
  "click",
  "double_click",
  "right_click",
  "type",
  "key",
  "scroll",
  "drag",
  "open_app",
  "focus_window",
  "launch_url",
  "write_clipboard",
]);

/** Guide mode allows only these (show, never act). */
export const GUIDE_ALLOWED_KINDS: ReadonlySet<SkyActionKind> = new Set([
  "observe",
  "wait",
  "say",
  "done",
  "ask_user",
]);

export interface SkySettings {
  enabled: boolean;
  mode: SkyMode;
  /** Provider/model used by the planner. Empty = first enabled vision model. */
  providerId: string;
  modelId: string;
  /** Optional second (vision) model for grounding when the planner has no vision. */
  groundingProviderId: string;
  groundingModelId: string;
  /** Optional safety decider model (risk scoring). Empty = offline gate only. */
  deciderProviderId: string;
  deciderModelId: string;
  sttBackend: SttBackend;
  sttLanguage: string;
  /** Loopback whisper server base URL (local STT). */
  sttLocalUrl: string;
  /** Cloud STT provider/model (uses the user's own key). */
  sttProviderId: string;
  sttModelId: string;
  /**
   * Built-in whisper (sky.8): path to a ggml model file — the user's own
   * ggml-large-v3-turbo-q5_0.bin or the on-demand download target. Empty =
   * app-data default (downloaded via the settings panel).
   */
  sttModelPath: string;
  maxSteps: number;
  maxTokensBudget: number;
  stepTimeoutMs: number;
  confirmations: boolean;
  privateApp: string;
  /** Extra app names the agent may control (blocklist overrides). */
  allowlist: string[];
  /** App names never controlled (read/open/close need confirmation). */
  blocklist: string[];
  shellAllowed: boolean;
  mcpEnabled: boolean;
}

export const DEFAULT_SKY_SETTINGS: SkySettings = {
  enabled: false,
  mode: "guide",
  providerId: "",
  modelId: "",
  groundingProviderId: "",
  groundingModelId: "",
  deciderProviderId: "",
  deciderModelId: "",
  sttBackend: "web",
  sttLanguage: "fa",
  sttLocalUrl: "http://127.0.0.1:8178",
  sttProviderId: "",
  sttModelId: "whisper-1",
  sttModelPath: "",
  maxSteps: 25,
  maxTokensBudget: 50000,
  stepTimeoutMs: 60000,
  confirmations: true,
  privateApp: "",
  allowlist: [],
  blocklist: [],
  shellAllowed: false,
  mcpEnabled: false,
};

export interface SkyTask {
  id: string;
  title: string;
  instruction: string;
  mode: SkyMode;
  providerId: string;
  modelId: string;
  status: SkyStatus;
  steps: number;
  tokensIn: number;
  tokensOut: number;
  summary?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SkyStep {
  id: string;
  taskId: string;
  index: number;
  action: SkyAction;
  /** Short human description (never contains keys or secrets). */
  description: string;
  result: "ok" | "denied" | "skipped" | "error" | "would";
  detail?: string;
  at: number;
}

export interface SkyAuditEntry {
  id: string;
  taskId: string;
  at: number;
  tool: string;
  target: string;
  result: string;
}

/** Screenshot payload from the helper (base64 JPEG, password-masked). */
export interface SkyFrame {
  width: number;
  height: number;
  /** JPEG base64 (no data: prefix). */
  jpegBase64: string;
  mimeType: string;
  /** Window title of the captured target (may be empty). */
  title?: string;
  /** UIA summary lines (element roles + names, capped). */
  uia?: string[];
  at: number;
}

export interface SkyWindowInfo {
  hwnd: number;
  title: string;
  processName: string;
  rect: { x: number; y: number; w: number; h: number };
  focused: boolean;
}

/** Parse the first JSON object out of model output and validate it. */
export function parseSkyAction(raw: string): SkyAction | null {
  if (!raw) return null;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  const result = SkyActionSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

/** Human-readable one-liner for an action (audit log / UI). */
export function describeAction(action: SkyAction): string {
  switch (action.kind) {
    case "observe":
      return "observe";
    case "click":
      return `click ${Math.round(action.x)},${Math.round(action.y)}`;
    case "double_click":
      return `double-click ${Math.round(action.x)},${Math.round(action.y)}`;
    case "right_click":
      return `right-click ${Math.round(action.x)},${Math.round(action.y)}`;
    case "type":
      return `type ${JSON.stringify(action.text.slice(0, 60))}`;
    case "key":
      return `key ${action.keys.join("+")}`;
    case "scroll":
      return `scroll ${Math.round(action.dx)},${Math.round(action.dy)}`;
    case "drag":
      return `drag ${Math.round(action.x1)},${Math.round(action.y1)} → ${Math.round(action.x2)},${Math.round(action.y2)}`;
    case "wait":
      return `wait ${action.ms}ms`;
    case "open_app":
      return `open app ${action.name}`;
    case "focus_window":
      return `focus window ${action.title}`;
    case "launch_url":
      return `open url ${action.url.slice(0, 80)}`;
    case "read_clipboard":
      return "read clipboard";
    case "write_clipboard":
      return `write clipboard (${action.text.length} chars)`;
    case "say":
      return `say ${JSON.stringify(action.text.slice(0, 80))}`;
    case "done":
      return `done: ${action.summary.slice(0, 80)}`;
    case "ask_user":
      return `ask user: ${action.question.slice(0, 80)}`;
    default:
      return "unknown";
  }
}
