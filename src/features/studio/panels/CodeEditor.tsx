// Monaco code editor (lazy). Monaco itself is fetched by @monaco-editor/loader
// from jsDelivr on first use (allowed by the app CSP). Until it is ready — or
// if it cannot load (offline, blocked CDN) — a plain textarea is used, so the
// code tools always work.

import * as React from "react";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings";

type MonacoModule = typeof import("@monaco-editor/react");
type Status = "loading" | "ready" | "failed";

let modulePromise: Promise<MonacoModule> | null = null;
let status: Status = "loading";

function loadMonaco(): Promise<MonacoModule> {
  if (!modulePromise) {
    modulePromise = import("@monaco-editor/react").then(async (mod) => {
      await Promise.race([
        mod.loader.init(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("monaco timeout")), 12_000)),
      ]);
      status = "ready";
      return mod;
    });
    modulePromise.catch(() => {
      status = "failed";
    });
  }
  return modulePromise;
}

export function CodeEditor({
  value,
  onChange,
  language,
  readOnly = false,
  height = 260,
  ariaLabel,
}: {
  value: string;
  onChange?: (value: string) => void;
  language: "css" | "html" | "javascript" | "json";
  readOnly?: boolean;
  height?: number;
  ariaLabel: string;
}) {
  const [mod, setMod] = React.useState<MonacoModule | null>(null);
  const [state, setState] = React.useState<Status>(status);
  const theme = useSettingsStore((s) => s.settings.theme);
  const dark = theme === "dark" || (theme !== "light" && typeof document !== "undefined" && document.documentElement.classList.contains("dark"));

  React.useEffect(() => {
    let alive = true;
    loadMonaco()
      .then((m) => {
        if (alive) {
          setMod(m);
          setState("ready");
        }
      })
      .catch(() => alive && setState("failed"));
    return () => {
      alive = false;
    };
  }, []);

  if (state === "ready" && mod) {
    const Editor = mod.default;
    return (
      <div className="overflow-hidden rounded-[10px] border border-[var(--border)]" style={{ height }}>
        <Editor
          value={value}
          language={language}
          theme={dark ? "vs-dark" : "vs"}
          onChange={(v) => onChange?.(v ?? "")}
          options={{
            readOnly,
            minimap: { enabled: false },
            fontSize: 12,
            lineNumbers: "on",
            scrollBeyondLastLine: false,
            wordWrap: "on",
            tabSize: 2,
            automaticLayout: true,
            fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
            padding: { top: 8 },
          }}
          aria-label={ariaLabel}
        />
      </div>
    );
  }
  return (
    <textarea
      aria-label={ariaLabel}
      value={value}
      readOnly={readOnly}
      spellCheck={false}
      onChange={(e) => onChange?.(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Tab" && !readOnly) {
          e.preventDefault();
          const el = e.currentTarget;
          const { selectionStart: s, selectionEnd: end } = el;
          const next = `${el.value.slice(0, s)}  ${el.value.slice(end)}`;
          onChange?.(next);
          requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2));
        }
      }}
      className={cn(
        "block w-full resize-y rounded-[10px] border border-[var(--border)] bg-[var(--code-bg,var(--surface-2))] p-2 font-mono text-[11.5px] leading-relaxed text-foreground outline-none focus:border-[var(--primary)]",
      )}
      style={{ height }}
    />
  );
}
