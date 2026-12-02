// Harnex Studio entry: a tiny always-loaded store + host. The workspace
// itself (canvas, inspector, Monaco, …) is a separate lazy chunk.

import * as React from "react";
import { create } from "zustand";

interface LauncherState {
  open: boolean;
  setOpen: (open: boolean) => void;
}

const STUDIO_HASH = "#studio";

export const useStudioLauncher = create<LauncherState>()((set) => ({
  open: typeof window !== "undefined" && window.location.hash === STUDIO_HASH,
  setOpen: (open) => {
    set({ open });
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (open && url.hash !== STUDIO_HASH) {
      url.hash = STUDIO_HASH;
      window.history.pushState({ studio: true }, "", url);
    } else if (!open && url.hash === STUDIO_HASH) {
      url.hash = "";
      window.history.replaceState(null, "", url.pathname + url.search);
    }
  },
}));

export const loadStudioWorkspace = () => import("./StudioWorkspace");
const StudioWorkspace = React.lazy(loadStudioWorkspace);

/** Mounted once by App. Renders nothing until the studio is opened. */
export function StudioHost() {
  const open = useStudioLauncher((s) => s.open);
  React.useEffect(() => {
    const sync = () => useStudioLauncher.setState({ open: window.location.hash === STUDIO_HASH });
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
    };
  }, []);
  if (!open) return null;
  return (
    <React.Suspense
      fallback={
        <div
          className="fixed inset-0 z-[80] grid place-items-center bg-background/80 backdrop-blur-md"
          role="status"
          aria-live="polite"
        >
          <span className="size-6 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
        </div>
      }
    >
      <StudioWorkspace onClose={() => useStudioLauncher.getState().setOpen(false)} />
    </React.Suspense>
  );
}
