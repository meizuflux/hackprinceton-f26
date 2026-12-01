import { Component, type ErrorInfo, type ReactNode } from "react";

interface AppErrorBoundaryProps {
  children: ReactNode;
}

interface AppErrorBoundaryState {
  error: Error | null;
}

/**
 * Catches render errors below it so a crash degrades to a calm, recoverable
 * screen instead of a blank page. Wraps `<App />` in `main.tsx`.
 */
export class AppErrorBoundary extends Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // React already logs the error; repeat it with context so the console
    // names where the failure was caught and carries the component stack.
    console.error(
      "[MapleTrace] Unhandled render error caught by AppErrorBoundary",
      error,
      info.componentStack,
    );
  }

  private reload = (): void => {
    location.reload();
  };

  private backToHome = (): void => {
    location.href = "/";
  };

  private focusReload = (button: HTMLButtonElement | null): void => {
    button?.focus();
  };

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="center-state" role="alert">
          <h2>Something went wrong</h2>
          <p>The workspace hit an unexpected error.</p>
          <button
            ref={this.focusReload}
            className="button button-primary"
            onClick={this.reload}
          >
            Reload
          </button>
          <button className="button button-secondary" onClick={this.backToHome}>
            Back to home
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
