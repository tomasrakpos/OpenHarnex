import { Component, type ReactNode } from "react";

interface SoftBoundaryProps {
  children?: ReactNode;
  /** Shown in place of the children if they throw. Defaults to nothing. */
  fallback?: ReactNode;
}

/**
 * Wraps a purely decorative piece (a WebGL sculpture, a shader backdrop).
 * If it cannot start - WebGL switched off, a lost GPU context, a chunk that
 * failed to download - only that piece is dropped and the screen around it
 * keeps working, instead of the whole app falling through to the crash page.
 */
export class SoftBoundary extends Component<SoftBoundaryProps, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: Error): void {
    console.warn("A decorative element could not start and was skipped:", error.message);
  }

  override render(): ReactNode {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children;
  }
}
