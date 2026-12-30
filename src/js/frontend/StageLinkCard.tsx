/**
 * The card for letting an AI play on this page: what it means, the code, and
 * from then on who is playing, with Pause and Disconnect always in reach.
 *
 * It stays on screen for as long as a link is open, whatever else is hidden.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import styles from '../../css/StageLinkCard.module.css';
import { formatCode } from '../core/stage-link/protocol.ts';
import { copyTextToClipboard } from '../utils/media/share-link.ts';
import {
  closeStageLink,
  getStageLinkState,
  openStageLink,
  replayStageShow,
  type StageLinkState,
  setStageLinkPaused,
  subscribeStageLink,
} from './stage-link/session.ts';

const CONNECTOR_ADDRESS = 'https://toil.fyi/mcp';

function inviteMessage(code: string): string {
  return `Connect to my Stims screen with the code ${formatCode(code)} and put on a show for me.`;
}

function endedText(reason: StageLinkState['endReason']): string {
  switch (reason) {
    case 'code-expired':
      return 'Nobody used the code in time, so it no longer works.';
    case 'timed-out':
      return 'Your AI was disconnected because it had been quiet for half an hour, or connected for three.';
    default:
      return 'The connection to your AI was lost.';
  }
}

function CopyButton({
  text,
  children,
  quiet = false,
}: {
  text: string;
  children: string;
  quiet?: boolean;
}) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), 2500);
    return () => clearTimeout(timer);
  }, [result]);
  return (
    <button
      type="button"
      className={quiet ? styles.quiet : styles.main}
      onClick={() =>
        void copyTextToClipboard(text).then((ok) =>
          setResult(ok ? 'copied' : 'failed'),
        )
      }
    >
      {result === 'copied'
        ? 'Copied'
        : result === 'failed'
          ? 'Could not copy'
          : children}
    </button>
  );
}

export function StageLinkCard({
  picture = null,
}: {
  /** What is on stage and whose it is. A show keeps the name plate and the
   * controls bar out of the picture, so the credit is here meanwhile. */
  picture?: { title: string; byline: string | null } | null;
}) {
  const link = useSyncExternalStore(subscribeStageLink, getStageLinkState);
  const card = useRef<HTMLElement>(null);
  const { status } = link;

  // The button just pressed is gone from the next step. Without this the
  // keyboard and a screen reader would be left at the top of the page.
  const lastStatus = useRef(status);
  useEffect(() => {
    const changed = lastStatus.current !== status;
    lastStatus.current = status;
    if (changed && document.activeElement === document.body) {
      card.current?.focus({ preventScroll: true });
    }
  }, [status]);

  if (status === 'closed') return null;
  const slim = status === 'connected';
  const showOn = slim && link.show?.state === 'playing' && !link.paused;
  const showOver = link.show?.state === 'finished';
  return (
    <section
      ref={card}
      className={slim ? `${styles.card} ${styles.slim}` : styles.card}
      aria-label="Let an AI play here"
      tabIndex={-1}
      data-stage-link={status}
      data-show-on={showOn || undefined}
    >
      {status === 'offer' ? (
        <>
          <h2 className={styles.title}>Let your AI play here</h2>
          <p className={styles.text}>
            Claude, ChatGPT or another AI app can play music and visuals on this
            page while you watch. You give it a code. Its music replaces
            whatever is playing here, or tell it to leave your own music on and
            do only the picture.
          </p>
          <p className={styles.note}>
            It can change the preset, the movement and the music, and put words
            and questions on the screen. It can't see your files, saved presets
            or microphone, change your settings, or turn off flash protection.
          </p>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.main}
              onClick={() => void openStageLink()}
            >
              Get a code (turns sound on)
            </button>
            <button
              type="button"
              className={styles.quiet}
              onClick={closeStageLink}
            >
              Not now
            </button>
          </div>
        </>
      ) : null}

      {status === 'opening' ? (
        <>
          <p className={styles.text} role="status">
            Getting a code…
          </p>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.quiet}
              onClick={closeStageLink}
            >
              Cancel
            </button>
          </div>
        </>
      ) : null}

      {status === 'waiting' && link.code ? (
        <>
          <h2 className={styles.title}>Give this code to your AI</h2>
          <p className={styles.code}>
            <span aria-hidden="true">{formatCode(link.code)}</span>
            <span className="sr-only">
              {link.code.toUpperCase().split('').join(' ')}
            </span>
          </p>
          <p className={styles.text} role="status">
            It works once, until{' '}
            {new Date(link.codeExpiresAt ?? 0).toLocaleTimeString([], {
              hour: 'numeric',
              minute: '2-digit',
            })}
            . Keep this page open and come back to it to watch.
          </p>
          <div className={styles.actions}>
            <CopyButton text={inviteMessage(link.code)}>
              Copy as a message
            </CopyButton>
            <button
              type="button"
              className={styles.quiet}
              onClick={closeStageLink}
            >
              Cancel
            </button>
          </div>
          <details className={styles.help}>
            <summary>First time?</summary>
            <p className={styles.text}>
              Your AI app needs the Stims connector. In its settings, add a
              custom connector with this address, then come back to your chat.
            </p>
            <p className={styles.address}>{CONNECTOR_ADDRESS}</p>
            <CopyButton text={CONNECTOR_ADDRESS} quiet>
              Copy address
            </CopyButton>
          </details>
        </>
      ) : null}

      {status === 'connected' ? (
        <>
          <p className={styles.text} role="status">
            {link.reconnecting ? (
              'Connection lost. Trying again…'
            ) : link.paused ? (
              link.show?.state === 'held' ? (
                'The show is paused. It picks up where it was.'
              ) : (
                'Your AI is paused. What was playing carries on.'
              )
            ) : showOver ? (
              'That was the show. Ask your AI for another, or see it again.'
            ) : link.lastAction ? (
              <>
                <strong>Your AI:</strong> {link.lastAction}
              </>
            ) : (
              'Your AI is connected.'
            )}
            {showOn && picture ? (
              <span className={styles.credit}>
                {picture.byline
                  ? `${picture.title} by ${picture.byline}`
                  : picture.title}
              </span>
            ) : null}
          </p>
          <div className={styles.actions}>
            {showOver && !link.paused ? (
              <button
                type="button"
                className={styles.quiet}
                onClick={replayStageShow}
              >
                Play it again
              </button>
            ) : null}
            <button
              type="button"
              className={styles.quiet}
              onClick={() => setStageLinkPaused(!link.paused)}
            >
              {link.paused ? 'Let it go on' : 'Pause AI'}
            </button>
            <button
              type="button"
              className={styles.main}
              onClick={closeStageLink}
            >
              Disconnect
            </button>
          </div>
        </>
      ) : null}

      {status === 'ended' || status === 'error' ? (
        <>
          <p className={styles.text} role="status">
            {status === 'error'
              ? 'Could not get a code. Check your connection and try again.'
              : endedText(link.endReason)}
          </p>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.main}
              onClick={() => void openStageLink()}
            >
              Get a new code
            </button>
            <button
              type="button"
              className={styles.quiet}
              onClick={closeStageLink}
            >
              Close
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}
