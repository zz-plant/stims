/**
 * What a panel shows in place of its content when that content failed to
 * load or came back empty: a title, a line of detail and, for a failure, a
 * Try again button that runs the load again.
 *
 * Before this, the Browse preset list said "The preset list didn't load" and
 * stopped there, so the only way back was a page reload, which also dropped
 * the session (the playing preset, the queue, the open panel). A failure
 * that can be retried offers it here, in the same place and words.
 *
 * Usage:
 *   <LoadState kind="error" title="The preset list didn't load"
 *     detail={error} onRetry={retryCatalog} />
 *   <LoadState kind="empty" title="Nothing matches that" detail="…"
 *     action={<button …>Clear filters</button>} />
 */
import type { ReactNode } from 'react';

export type LoadStateProps = {
  kind: 'error' | 'empty';
  title: string;
  detail?: ReactNode;
  /** Runs the failed load again. Shown only for `kind="error"`. */
  onRetry?: () => void;
  /** Disables Try again while the retried load is in flight. */
  retrying?: boolean;
  /** Another way forward, shown after Try again (or alone when empty). */
  action?: ReactNode;
  className?: string;
};

export function LoadState({
  kind,
  title,
  detail,
  onRetry,
  retrying = false,
  action,
  className,
}: LoadStateProps) {
  return (
    <div
      className={className ? `ctl-empty ${className}` : 'ctl-empty'}
      role={kind === 'error' ? 'alert' : undefined}
      data-load-state={kind}
    >
      <span className="ctl-empty__title">{title}</span>
      {detail ? <p className="ctl-empty__body">{detail}</p> : null}
      {kind === 'error' && onRetry ? (
        <button
          type="button"
          className="ctl-btn"
          onClick={onRetry}
          disabled={retrying}
          aria-busy={retrying || undefined}
        >
          {retrying ? 'Trying again…' : 'Try again'}
        </button>
      ) : null}
      {action}
    </div>
  );
}
