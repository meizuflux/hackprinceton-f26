import { Component, type ErrorInfo, type ReactNode } from "react";

/**
 * A readable recovery screen for render failures. The workspace is presentation
 * over backend data, so reloading the case or leaving the page never loses evidence.
 */
export function ErrorFallback({
  title = "Something went wrong",
  detail = "This part of MapleTrace could not be displayed. The case data on the server is unchanged.",
  onRetry,
}: {
  title?: string;
  detail?: string;
  onRetry?: () => void;
}) {
  return (
    <div className="center-state" role="alert">
      <h2>{title}</h2>
      <p>{detail}</p>
      <div className="center-state-actions">
        {onRetry && (
          <button
            type="button"
            className="button button-secondary"
            onClick={onRetry}
          >
            Try again
          </button>
        )}
        <a className="button button-primary" href="/projects">
          Back to projects
        </a>
      </div>
    </div>
  );
}

/** Catches render failures in one panel instead of blanking the whole app. */
export class ErrorBoundary extends Component<
  {
    children: ReactNode;
    /** Render a custom recovery screen; receives a reset callback. */
    fallback?: (retry: () => void) => ReactNode;
    title?: string;
  },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("MapleTrace render error", error, info.componentStack);
  }

  private retry = () => this.setState({ failed: false });

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.fallback) return this.props.fallback(this.retry);
    return <ErrorFallback title={this.props.title} onRetry={this.retry} />;
  }
}
