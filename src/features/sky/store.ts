// SkyHarness UI store (Zustand). Settings persist in the existing
// IndexedDB meta table via ./db.ts — no second storage, no key files.
import { create } from "zustand";
import { loadSkySettings, saveSkySettings } from "./db";
import type { SkySettings, SkyStatus } from "./types";
import { DEFAULT_SKY_SETTINGS } from "./types";
import { SkyAgent } from "./agent";

interface SkyUiState {
  settings: SkySettings;
  ready: boolean;
  status: SkyStatus;
  statusDetail: string;
  lastSay: string;
  steps: number;
  tokensIn: number;
  tokensOut: number;
  agent: SkyAgent | null;
  load: () => Promise<void>;
  update: (patch: Partial<SkySettings>) => Promise<void>;
  setStatus: (status: SkyStatus, detail?: string) => void;
  setSay: (text: string) => void;
}

export const useSkyStore = create<SkyUiState>()((set, get) => ({
  settings: DEFAULT_SKY_SETTINGS,
  ready: false,
  status: "idle",
  statusDetail: "",
  lastSay: "",
  steps: 0,
  tokensIn: 0,
  tokensOut: 0,
  agent: null,

  load: async () => {
    if (get().ready) return;
    const settings = await loadSkySettings().catch(() => DEFAULT_SKY_SETTINGS);
    set({ settings, ready: true, agent: new SkyAgent() });
  },

  update: async (patch) => {
    const next = { ...get().settings, ...patch };
    set({ settings: next });
    await saveSkySettings(next).catch(() => undefined);
  },

  setStatus: (status, detail) => set({ status, statusDetail: detail ?? "" }),
  setSay: (text) => set({ lastSay: text }),
}));
