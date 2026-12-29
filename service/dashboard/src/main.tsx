import { Component, type ReactNode, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { icons } from './icons';
import './styles.css';

/** Shows a failure of a page. Without it React leaves a blank page. */
class PageFailure extends Component<{ children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? 'unknown' };
  }

  render() {
    if (this.state.error === null) return this.props.children;
    return (
      <main className="center">
        <h1>This page stopped working</h1>
        <p>Load it again. If it stops again, send us this message:</p>
        <p>
          <code>{String(this.state.error)}</code>
        </p>
        <button type="button" className="btn" onClick={() => window.location.reload()}>
          {icons.refresh}
          Load again
        </button>
      </main>
    );
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PageFailure>
      <App />
    </PageFailure>
  </StrictMode>,
);
