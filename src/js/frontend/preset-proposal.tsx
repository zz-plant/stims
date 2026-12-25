import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type ActionSurface,
  noteActionUse,
} from '../core/services/action-telemetry.ts';
import {
  computeSourceDiff,
  samePresetSource,
} from '../milkdrop/overlay/source-diff.ts';
import { type AiRunKind, markAiRunApplied, recordAiRun } from './ai-history.ts';
import { refinePresetSource } from './preset-refine.ts';

export type PresetProposal = {
  label: string;
  base: string;
  next: string;
  applied: string;
  /** The history entry this proposal created, for marking it applied. */
  runId?: string;
};

export type ProposalFailure = {
  message: string;
  prompt: string;
};

export type ProposalOutcome = 'ok' | 'cancelled' | 'failed' | 'superseded';

/**
 * A restyle or AI edit, held as a diff until someone presses Apply.
 *
 * It used to replace the running preset directly, with no way to see what
 * changed and nothing to undo it with, and the result was saved as the
 * preset's draft. Shared by the Refine panel and the editor's describe field,
 * so both review a change the same way.
 */
export function usePresetProposal({
  currentSource,
  applySource,
  surface,
  aiUnavailableNote,
}: {
  currentSource: string;
  applySource: (source: string) => void;
  surface: ActionSurface;
  /** What still works here, said when the AI service does not answer. */
  aiUnavailableNote: string;
}) {
  const [proposal, setProposal] = useState<PresetProposal | null>(null);
  const [response, setResponse] = useState<string | null>(null);
  const [failure, setFailure] = useState<ProposalFailure | null>(null);
  const refineController = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      refineController.current?.abort();
      refineController.current = null;
    },
    [],
  );

  // Only state setters and module calls inside, so one identity serves every
  // render.
  const propose = useCallback(
    (
      label: string,
      base: string,
      next: string,
      applied: string,
      meta?: {
        kind?: AiRunKind;
        prompt?: string;
        provider?: string;
      },
    ) => {
      if (samePresetSource(base, next)) {
        setProposal(null);
        setResponse(`${label} would not change this preset.`);
        return;
      }
      setFailure(null);
      setResponse(null);
      const entry = recordAiRun({
        kind: meta?.kind ?? 'refine',
        prompt: meta?.prompt ?? label,
        provider: meta?.provider ?? 'Stims AI model',
        summary: applied,
        status: 'done',
        source: next,
        base,
        applied: false,
      });
      setProposal({ label, base, next, applied, runId: entry.id });
    },
    [],
  );

  const apply = () => {
    if (!proposal) return;
    // The diff was computed against `base`; applying it over anything else
    // (an edit made meanwhile, another preset) would discard that.
    if (!samePresetSource(proposal.base, currentSource)) {
      setProposal(null);
      setResponse(
        `${proposal.label}: the preset changed while this was open, so nothing was applied. Run it again.`,
      );
      return;
    }
    noteActionUse('apply-proposed-change', surface);
    if (proposal.runId) markAiRunApplied(proposal.runId);
    applySource(proposal.next);
    setResponse(proposal.applied);
    setProposal(null);
  };

  const describeChange = async (
    instruction: string,
  ): Promise<ProposalOutcome> => {
    noteActionUse('describe-change', surface);
    refineController.current?.abort();
    const controller = new AbortController();
    refineController.current = controller;
    setFailure(null);
    // The attempt runs as an inner function so its early returns end the
    // attempt instead of the handler. A `finally` clause or a throw inside
    // try is a whole-file React Compiler bailout.
    const attempt = async (): Promise<ProposalOutcome> => {
      const refinement = await refinePresetSource(
        currentSource,
        instruction,
        controller.signal,
      );
      // A newer request or another panel action owns the state now; a late
      // answer from this one must not overwrite it.
      if (refineController.current !== controller) return 'superseded';
      if (refinement.method === 'cancelled') {
        setResponse('Cancelled.');
        return 'cancelled';
      }
      if (refinement.method === 'none') {
        const message = `AI is unavailable (${refinement.aiError}). ${aiUnavailableNote}`;
        setResponse(message);
        setFailure({ message, prompt: instruction });
        return 'failed';
      }
      const fromAi = refinement.method === 'ai';
      // The fallback is named in the proposal's own heading: it used to look
      // like the AI's answer until after Apply, and the note said "applied"
      // about a change still waiting for review.
      propose(
        fromAi ? 'AI refinement' : `${refinement.label} restyle, not from AI`,
        currentSource,
        refinement.milkSource,
        fromAi
          ? refinement.title
            ? `Refined: ${refinement.title}`
            : 'Change applied.'
          : `AI is unavailable, so this is the ${refinement.label} restyle, made in this browser. Review it before applying.`,
        {
          kind: fromAi ? 'refine' : 'restyle',
          prompt: instruction,
          provider: fromAi ? 'Stims AI model' : 'This browser',
        },
      );
      return 'ok';
    };
    try {
      return await attempt();
    } catch (err) {
      if (refineController.current !== controller) return 'superseded';
      if (controller.signal.aborted) {
        setResponse('Cancelled.');
        return 'cancelled';
      }
      const error = err as Error;
      const message = `Could not apply the change: ${error.message}`;
      setResponse(message);
      setFailure({ message, prompt: instruction });
      return 'failed';
    }
  };

  /** Stops the current request and keeps its late answer from writing state. */
  const cancel = useCallback(() => {
    refineController.current?.abort();
  }, []);

  /** Cancels any request and drops its claim on the state immediately. */
  const supersede = useCallback(() => {
    refineController.current?.abort();
    refineController.current = null;
  }, []);

  return {
    proposal,
    response,
    failure,
    setResponse,
    propose,
    apply,
    cancel,
    supersede,
    clearFailure: () => setFailure(null),
    discard: () => setProposal(null),
    describeChange,
  };
}

export function ProposalReview({
  proposal,
  onApply,
  onDiscard,
}: {
  proposal: PresetProposal;
  onApply: () => void;
  onDiscard: () => void;
}) {
  const diff = useMemo(
    () => computeSourceDiff(proposal.base, proposal.next),
    [proposal],
  );
  return (
    <section
      className="stims-shell__refine-proposal"
      aria-label={`${proposal.label}: proposed change`}
    >
      <p className="stims-shell__refine-proposal-head">
        Review the change: {proposal.label}
      </p>
      <pre className="stims-shell__refine-diff">
        {diff.map((line, index) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: diff rows are positional and re-rendered whole
            key={index}
            className={`stims-shell__refine-diff-line stims-shell__refine-diff-line--${line.kind}`}
          >
            {line.kind === 'add'
              ? '+ '
              : line.kind === 'del'
                ? '- '
                : line.kind === 'gap'
                  ? '⋯ '
                  : '  '}
            {line.text}
            {'\n'}
          </span>
        ))}
      </pre>
      <div className="stims-shell__refine-actions">
        <button
          type="button"
          className="stims-shell__refine-btn"
          onClick={onApply}
        >
          Apply
        </button>
        <button
          type="button"
          className="stims-shell__refine-btn stims-shell__refine-btn--secondary"
          onClick={onDiscard}
        >
          Discard
        </button>
      </div>
    </section>
  );
}
