/**
 * What an AI has written over the picture: a title or a countdown in the
 * middle, a line underneath, and a question to press an answer to.
 *
 * Text only. The words are React children, so nothing in them can become
 * markup or a link, and they fade rather than flash.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import styles from '../../css/StageWords.module.css';
import {
  getStageWords,
  pickChoice,
  type StageWordsState,
  subscribeStageWords,
} from './stage-link/stage-words.ts';
import { ToggleButton } from './ui/ToggleButton.tsx';

const FADE_MS = 450;

/** Keeps the last words mounted while they fade out. */
function useFading<T extends { id: number }>(
  current: T | null,
): { shown: T; leaving: boolean } | null {
  const [last, setLast] = useState<T | null>(null);
  useEffect(() => {
    if (current) {
      setLast(current);
      return;
    }
    const timer = setTimeout(() => setLast(null), FADE_MS);
    return () => clearTimeout(timer);
  }, [current]);
  const shown = current ?? last;
  return shown ? { shown, leaving: current === null } : null;
}

const fade = (leaving: boolean, base: string | undefined) =>
  leaving ? `${base} ${styles.leaving}` : base;

function Question({ ask }: { ask: NonNullable<StageWordsState['ask']> }) {
  // Number keys answer too, for a laptop across the room or a clicker.
  const open = !ask.closed;
  const count = ask.choices.length;
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest('input, textarea, select, [contenteditable]')
      ) {
        return;
      }
      const choice = Number(event.key) - 1;
      if (!Number.isInteger(choice) || choice < 0 || choice >= count) return;
      // Ahead of the stage's own number keys, for as long as it is open.
      event.preventDefault();
      event.stopImmediatePropagation();
      pickChoice(choice);
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () =>
      window.removeEventListener('keydown', onKey, { capture: true });
  }, [open, count]);

  return (
    <fieldset className={styles.ask} data-closed={ask.closed || undefined}>
      <legend className={styles.question}>{ask.question}</legend>
      <div className={styles.choices}>
        {ask.choices.map((label, index) => (
          <ToggleButton
            // The choices never change while a question is up.
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed list
            key={index}
            className={styles.choice}
            pressed={ask.picked === index}
            disabled={ask.closed}
            onClick={() => pickChoice(index)}
          >
            <span className={styles.number} aria-hidden="true">
              {index + 1}
            </span>
            {label}
          </ToggleButton>
        ))}
      </div>
      <span className={styles.track} aria-hidden="true">
        {ask.closed ? null : (
          <span
            className={styles.time}
            style={{ animationDuration: `${ask.seconds}s` }}
          />
        )}
      </span>
    </fieldset>
  );
}

export function StageWords() {
  const words = useSyncExternalStore(subscribeStageWords, getStageWords);
  const middle = useFading(words.middle);
  const line = useFading(words.line);
  // Announced once each, without the countdown's every number.
  const [spoken, setSpoken] = useState('');
  const latest =
    words.line?.text ?? (words.middle?.count ? null : words.middle?.text);
  if (latest && latest !== spoken) setSpoken(latest);
  if (!middle && !line && !words.ask) return null;
  return (
    <div className={styles.layer} data-stage-words="">
      <p className="sr-only" role="status">
        {spoken}
      </p>
      {middle ? (
        <p
          // One countdown is one block whose number changes. Remounting it
          // would blink its backing on every beat.
          key={middle.shown.count ? 'count' : middle.shown.id}
          className={fade(
            middle.leaving,
            middle.shown.count ? styles.count : styles.title,
          )}
          aria-hidden="true"
        >
          <span>{middle.shown.text}</span>
        </p>
      ) : null}
      <div className={styles.foot}>
        {line ? (
          <p
            key={line.shown.id}
            className={fade(line.leaving, styles.line)}
            aria-hidden="true"
          >
            {line.shown.text}
          </p>
        ) : null}
        {words.ask ? <Question key={words.ask.id} ask={words.ask} /> : null}
      </div>
    </div>
  );
}
