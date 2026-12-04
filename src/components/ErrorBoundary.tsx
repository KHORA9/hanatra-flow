import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

interface Props {
  children: ReactNode;
  /** Shown in the fallback so the operator knows which surface failed. */
  label?: string;
  /** Root-level boundaries fill the window; panel-level ones fill their panel. */
  variant?: "panel" | "root";
}

interface State {
  error: Error | null;
}

/**
 * A render error anywhere under React's root unmounts the whole tree — one bad
 * panel used to take the entire workspace with it, losing every live PTY and
 * embed on screen. Each panel body and the app root get their own boundary so a
 * failure stays inside the thing that failed and can be retried in place.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(
      `[flow] ${this.props.label ?? "app"} crashed`,
      error,
      info.componentStack
    );
  }

  private retry = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    const isRoot = this.props.variant === "root";

    return (
      <div
        role="alert"
        className={
          isRoot
            ? "flex h-full w-full flex-col items-center justify-center gap-3 bg-[var(--bg-1)] p-8 text-center"
            : "flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center"
        }
      >
        <AlertTriangle size={isRoot ? 20 : 16} className="text-peach-400/70" />
        <div className="text-[12px] text-[var(--fg)]">
          {this.props.label ?? "This panel"} stopped working
        </div>
        <div className="max-w-[36ch] break-words font-mono text-[10px] leading-relaxed text-[var(--fg-muted)]">
          {error.message || String(error)}
        </div>
        <button
          onClick={this.retry}
          className="mt-1 flex items-center gap-1.5 rounded-md bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-[var(--fg)] transition-colors hover:bg-white/[0.08]"
        >
          <RotateCcw size={11} /> Retry
        </button>
      </div>
    );
  }
}
