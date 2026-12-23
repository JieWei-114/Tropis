import { Component, type ReactNode, type ErrorInfo } from 'react';
import { reportUiError } from '../../lib/errorReporting';
import { ErrorFallback } from './ErrorFallback';

interface Props {
  children: ReactNode;
  /** Where this boundary sits, reported with the error (`app`, `route`, `chart.events`…). */
  name: string;
  /**
   * `page` fills the content area; `panel` replaces one widget and leaves
   * the rest of the page working.
   */
  variant?: 'page' | 'panel';
}

interface State {
  error: Error | null;
}

/**
 * Catches a render error below it and shows a fallback instead of unmounting
 * the whole tree. React has no hook for this, so it stays a class; the
 * fallback is a function component so it can translate.
 *
 * Boundaries are nested on purpose: one around the app (so even the login
 * screen cannot go blank), one around the routes keyed by path (so leaving a
 * crashed page clears it), and one per panel (so one broken chart does not
 * take the page down).
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportUiError(error, this.props.name, info.componentStack);
  }

  reset = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <ErrorFallback
        error={error}
        variant={this.props.variant ?? 'page'}
        onRetry={this.reset}
      />
    );
  }
}
