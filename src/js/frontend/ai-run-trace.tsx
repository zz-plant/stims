/**
 * Shared AI-run UI primitives: the step trace a long job leaves behind, the
 * failed-run card that keeps the prompt, suggestion chips for an empty
 * prompt, and the context chips that say what is about to be sent.
 */
import { useCallback, useState } from 'react';
import type { AiHistoryEntry } from './ai-history.ts';
import { UiIcon } from './UiIcon.tsx';

export type AiStepStatus = 'running' | 'done' | 'failed' | 'cancelled';

export type AiStep = {
  label: string;
  status: AiStepStatus;
  startedAt: number;
  durationMs?: number;
};

/** Tracks the steps of one in-flight AI action, with elapsed times. */
export function useAiSteps() {
  const [steps, setSteps] = useState<AiStep[]>([]);
  const begin = useCallback((label: string) => {
    setSteps([{ label, status: 'running', startedAt: Date.now() }]);
  }, []);
  const step = useCallback((label: string) => {
    const now = Date.now();
    setSteps((previous) => [
      ...previous.map((entry) =>
        entry.status === 'running'
          ? {
              ...entry,
              status: 'done' as const,
              durationMs: now - entry.startedAt,
            }
          : entry,
      ),
      { label, status: 'running' as const, startedAt: now },
    ]);
  }, []);
  const end = useCallback((status: AiStepStatus) => {
    const now = Date.now();
    setSteps((previous) =>
      previous.map((entry) =>
        entry.status === 'running'
          ? { ...entry, status, durationMs: now - entry.startedAt }
          : entry,
      ),
    );
  }, []);
  const reset = useCallback(() => setSteps([]), []);
  return { steps, begin, step, end, reset };
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

const STEP_WORD: Record<AiStepStatus, string> = {
  running: 'running',
  done: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
};

/** Collapsible trace of what a run did, so a slow job is not a blank spinner. */
export function AiRunTrace({
  steps,
  title = 'Run log',
}: {
  steps: readonly AiStep[];
  title?: string;
}) {
  if (steps.length === 0) return null;
  const running = steps.find((entry) => entry.status === 'running');
  return (
    <details className="stims-ai-trace" open={running ? true : undefined}>
      <summary className="stims-ai-trace__summary">
        {running ? `${title}: ${running.label}…` : title}
      </summary>
      <ol className="stims-ai-trace__list">
        {steps.map((entry, index) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: steps are positional and replaced whole
            key={index}
            className={`stims-ai-trace__step stims-ai-trace__step--${entry.status}`}
          >
            <span className="stims-ai-trace__mark" aria-hidden="true" />
            <span className="stims-ai-trace__label">{entry.label}</span>
            <span className="stims-ai-trace__meta">
              {STEP_WORD[entry.status]}
              {entry.durationMs !== undefined
                ? ` · ${formatDuration(entry.durationMs)}`
                : ''}
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}

/** A failed run, with the prompt kept and the two ways forward. */
export function AiFailureCard({
  message,
  prompt,
  onRetry,
  onEdit,
  retryLabel = 'Retry',
}: {
  message: string;
  prompt?: string;
  onRetry: () => void;
  onEdit?: () => void;
  retryLabel?: string;
}) {
  return (
    <section className="stims-ai-failure" role="alert">
      <p className="stims-ai-failure__message">{message}</p>
      {prompt ? (
        <p className="stims-ai-failure__prompt">
          Your prompt is still here: <q>{prompt}</q>
        </p>
      ) : null}
      <div className="stims-ai-failure__actions">
        <button type="button" className="stims-ai-btn" onClick={onRetry}>
          {retryLabel}
        </button>
        {onEdit ? (
          <button
            type="button"
            className="stims-ai-btn stims-ai-btn--secondary"
            onClick={onEdit}
          >
            Edit prompt
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** Starter or follow-up prompts, one tap to fill or extend the prompt. */
export function AiSuggestionChips({
  label,
  suggestions,
  onPick,
}: {
  label: string;
  suggestions: readonly string[];
  onPick: (suggestion: string) => void;
}) {
  return (
    <div className="stims-ai-chips">
      <span className="stims-ai-chips__label">{label}</span>
      {suggestions.map((suggestion) => (
        <button
          key={suggestion}
          type="button"
          className="stims-ai-chip"
          onClick={() => onPick(suggestion)}
        >
          {suggestion}
        </button>
      ))}
    </div>
  );
}

export type AiContextItem = {
  id: string;
  label: string;
  /** Present when the item can be taken out of the request. */
  onRemove?: () => void;
};

/** What the request will carry, in plain words, before it is sent. */
export function AiContextChips({
  label = 'Sent with this request',
  items,
}: {
  label?: string;
  items: readonly AiContextItem[];
}) {
  if (items.length === 0) return null;
  return (
    <div className="stims-ai-chips">
      <span className="stims-ai-chips__label">{label}</span>
      {items.map((item) => (
        <span key={item.id} className="stims-ai-chip stims-ai-chip--context">
          {item.label}
          {item.onRemove ? (
            <button
              type="button"
              className="stims-ai-chip__remove"
              aria-label={`Remove ${item.label}`}
              onClick={item.onRemove}
            >
              <UiIcon
                name="close"
                className="stims-icon-slot stims-icon-slot--sm"
              />
            </button>
          ) : null}
        </span>
      ))}
    </div>
  );
}

const KIND_WORD: Record<AiHistoryEntry['kind'], string> = {
  generate: 'Generated',
  refine: 'Refined',
  describe: 'Described',
  restyle: 'Restyled',
  explain: 'Explained',
  review: 'Checked',
};

function formatWhen(at: number): string {
  const minutes = Math.floor(Math.max(0, Date.now() - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

/** Recent runs, with restore and revert when the entry can support them. */
export function AiHistoryList({
  entries,
  onRestore,
  onRevert,
  onClear,
}: {
  entries: readonly AiHistoryEntry[];
  onRestore?: (entry: AiHistoryEntry) => void;
  onRevert?: (entry: AiHistoryEntry) => void;
  onClear?: () => void;
}) {
  if (entries.length === 0) return null;
  return (
    <section className="stims-ai-history" aria-label="Recent AI runs">
      <div className="stims-ai-history__head">
        <h3 className="stims-ai-history__title">Recent AI runs</h3>
        {onClear ? (
          <button
            type="button"
            className="stims-ai-history__clear"
            onClick={onClear}
          >
            Clear
          </button>
        ) : null}
      </div>
      <ul className="stims-ai-history__list">
        {entries.map((entry) => (
          <li key={entry.id} className="stims-ai-history__item">
            <div className="stims-ai-history__meta">
              <span>{KIND_WORD[entry.kind]}</span>
              <span>{entry.provider}</span>
              <span>{formatWhen(entry.at)}</span>
              {entry.status !== 'done' ? <span>{entry.status}</span> : null}
            </div>
            {entry.prompt ? (
              <p className="stims-ai-history__prompt">{entry.prompt}</p>
            ) : null}
            <p className="stims-ai-history__summary">{entry.summary}</p>
            <div className="stims-ai-history__actions">
              {entry.applied && entry.base && onRevert ? (
                <button
                  type="button"
                  className="stims-ai-btn stims-ai-btn--secondary"
                  onClick={() => onRevert(entry)}
                >
                  Revert
                </button>
              ) : null}
              {entry.source && onRestore ? (
                <button
                  type="button"
                  className="stims-ai-btn stims-ai-btn--secondary"
                  onClick={() => onRestore(entry)}
                >
                  Restore
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
