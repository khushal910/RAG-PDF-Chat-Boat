import { Component } from "react";

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    if (import.meta.env.DEV) {
      console.error("Unhandled UI error:", error, info);
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <main className="app-shell">
          <section className="upload-panel">
            <p className="eyebrow">Something went wrong</p>
            <h2>An unexpected error occurred.</h2>
            <p className="lead">
              Please reload the page to continue working with your documents.
            </p>
            <div className="action-row">
              <button className="button" type="button" onClick={() => window.location.reload()}>
                Reload Page
              </button>
            </div>
          </section>
        </main>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
