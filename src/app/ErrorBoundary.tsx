// Main app view ErrorBoundary; change its view behavior here and keep shared state in sync.
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Logo } from "@/components/Logo";
import { Button } from "@/components/ui/button";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
  info: ErrorInfo | null;
}

/**
 * Last line of defence. A render crash must never leave the user with a blank
 * screen and no way to recover, so we surface the message and offer a reload.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null, info: null };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({ error, info });
    // Keep the console useful for anyone debugging locally.
    console.error("OpenHarnex crashed:", error, info.componentStack);
  }

  override render(): ReactNode {
    const { error, info } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="app-ambient flex min-h-dvh items-center justify-center px-4 py-10">
        <div className="surface-card relative z-10 w-full max-w-[520px] p-6 text-center sm:p-8">
          <div className="mx-auto flex w-fit items-center gap-2">
            <Logo size={34} />
            <span className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">OpenHarnex</span>
          </div>

          <span className="mx-auto mt-5 grid size-11 place-items-center rounded-[14px] bg-[var(--destructive-soft)] text-[var(--destructive)]">
            <AlertTriangle className="size-5" />
          </span>
          <h1 className="mt-3 text-[17px] font-semibold text-foreground">Something went wrong</h1>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--muted-foreground)]">
            Please reload the page to continue.
          </p>

          {error?.message ? (
            <details className="mt-4 rounded-[12px] border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-left">
              <summary className="cursor-pointer select-none text-[11px] font-medium text-[var(--muted-foreground)]">
                Technical details
              </summary>
              <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-words font-mono text-[10.5px] leading-relaxed text-[var(--foreground-soft)]">
                {String(error.message)}
                {info?.componentStack ? `\n\nComponent trace:${info.componentStack}` : ""}
              </pre>
            </details>
          ) : null}

          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <Button onClick={() => window.location.reload()}>
              <RefreshCw className="size-3.5" /> Reload
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                this.setState({ error: null, info: null });
              }}
            >
              Try again
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
