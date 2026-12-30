import type { ReactNode } from 'react';
import { Component } from 'react';

/**
 * What browsers and Vite say when a lazily loaded file does not arrive:
 * Chrome, Firefox, Safari, then Vite for a chunk's stylesheet.
 */
const LOAD_FAILURE =
  /dynamically imported module|importing a module script failed|unable to preload css/i;

/**
 * Keeps a panel whose code did not load inside its own sheet.
 *
 * A tab left open through a release asks for a file the release removed. That
 * used to reach StimsErrorBoundary, which replaced the whole app: opening
 * Settings stopped the music. Only the visitor can say when to reload, because
 * a reload ends the audio. Any other error passes through.
 *
 * Give it the panel's id as `key`, so another panel starts clean, and a
 * `frame` where no sheet is open around it to hold the message.
 */
export class PanelLoadBoundary extends Component<
  { children: ReactNode; frame?: (message: ReactNode) => ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (!LOAD_FAILURE.test(error.message)) throw error;
    const message = (
      <div role="alert" data-panel-error>
        <p className="stims-shell__error-copy">
          This panel couldn’t load. Stims may have been updated since you opened
          this page. Reload to use it. Reloading stops any music.
        </p>
        <button
          type="button"
          className="stims-shell__error-btn stims-shell__error-btn--primary"
          onClick={() => window.location.reload()}
        >
          Reload page
        </button>
      </div>
    );
    return this.props.frame?.(message) ?? message;
  }
}
