import styles from '../../css/VisualSessionControls.module.css';
import type { VisualSessionState } from '../core/visual-session.ts';

/**
 * Controls for a session without sound (`?driver=autonomous|touch|still`).
 *
 * The session opens on a stationary preview and nothing moves until the
 * viewer presses Start: a link can choose the driver but cannot start motion
 * by itself. Pause holds the clock, feedback and modulators together, and
 * Resume carries on from the same frame. Still switches to one stationary
 * picture, which is also where reduced motion starts. Exit returns to the
 * ordinary start page. No control here creates an audio context.
 */
export interface VisualSessionControlsProps {
  session: VisualSessionState | null;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onStill: () => void;
  onMove: () => void;
  onExit: () => void;
}

export function describeVisualSession(session: VisualSessionState): string {
  if (session.driver === 'still') {
    return session.reducedMotionDefault
      ? 'A still picture, because your device asks for reduced motion. No sound.'
      : 'A still picture. No sound.';
  }
  switch (session.phase) {
    case 'preview':
      return 'A preview. Nothing moves or sounds until you start it.';
    case 'running':
      return session.driver === 'touch'
        ? 'Moving on its own, and your touch can disturb it. No sound.'
        : 'Moving on its own. No sound.';
    case 'paused':
      return 'Paused on this frame. Resume carries on from here.';
    default:
      return '';
  }
}

export function VisualSessionControls({
  session,
  onStart,
  onPause,
  onResume,
  onStill,
  onMove,
  onExit,
}: VisualSessionControlsProps) {
  if (!session || session.phase === 'stopped') {
    return null;
  }

  const still = session.driver === 'still';

  return (
    <section
      className={styles.controls}
      aria-label="Visual session"
      data-visual-session-phase={session.phase}
      data-visual-session-driver={session.driver}
    >
      <p className={styles.status} role="status" aria-live="polite">
        {describeVisualSession(session)}
      </p>
      <div className={styles.actions}>
        {still ? (
          <button
            type="button"
            className={`${styles.action} ${styles.primary}`}
            onClick={onMove}
          >
            Allow motion
          </button>
        ) : session.phase === 'preview' ? (
          <button
            type="button"
            className={`${styles.action} ${styles.primary}`}
            onClick={onStart}
          >
            Start
          </button>
        ) : session.phase === 'running' ? (
          <button type="button" className={styles.action} onClick={onPause}>
            Pause
          </button>
        ) : (
          <button
            type="button"
            className={`${styles.action} ${styles.primary}`}
            onClick={onResume}
          >
            Resume
          </button>
        )}
        {still ? null : (
          <button type="button" className={styles.action} onClick={onStill}>
            Still
          </button>
        )}
        <button type="button" className={styles.action} onClick={onExit}>
          Exit
        </button>
      </div>
    </section>
  );
}
