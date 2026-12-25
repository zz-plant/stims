/**
 * The Refine with AI panel: one-click restyles, described changes, equation
 * explanations, and the history list for applied runs. Proposal diffs and
 * the abortable request live in `preset-proposal.tsx`; this file owns the
 * panel's action sequencing and keeps a late answer from an older action
 * from overwriting a newer one.
 */
import {
  analyzePresetMath,
  type PresetMathAnalysis,
} from 'milkdrop-toolchain/src/preset-math-analyzer.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  mutatePresetStyle,
  PRESET_MUTATION_STYLES,
  type PresetMutationStyle,
} from '../milkdrop/preset-mutations.ts';
import { clearAiHistory, recordAiRun, useAiHistory } from './ai-history.ts';
import {
  AiContextChips,
  AiFailureCard,
  AiHistoryList,
  AiRunTrace,
  AiSuggestionChips,
  useAiSteps,
} from './ai-run-trace.tsx';
import { useEngineSnapshot } from './engine-context.tsx';
import { ProposalReview, usePresetProposal } from './preset-proposal.tsx';
import { restyleLabel } from './preset-refine.ts';
import { useWorkspace } from './workspace-context.tsx';

const REFINE_SUGGESTIONS = ['more blue', 'faster motion', 'more bass reaction'];

export function RefinePanel() {
  const [instruction, setInstruction] = useState('');
  const [state, setState] = useState<'idle' | 'refining' | 'explaining'>(
    'idle',
  );
  const [analysis, setAnalysis] = useState<PresetMathAnalysis | null>(null);
  const instructionRef = useRef<HTMLTextAreaElement | null>(null);
  const explainControllerRef = useRef<AbortController | null>(null);
  /** Bumped whenever a new action takes over, so a late answer cannot land. */
  const actionRunRef = useRef(0);
  const { engine, ui } = useWorkspace();
  const { engineSnapshot } = useEngineSnapshot();
  const history = useAiHistory();
  const { steps, begin, step, end } = useAiSteps();
  const currentSource = engineSnapshot?.currentSource ?? '';
  const {
    proposal,
    response,
    failure,
    setResponse,
    propose,
    apply,
    discard,
    cancel,
    supersede,
    clearFailure,
    describeChange,
  } = usePresetProposal({
    currentSource,
    applySource: (source) => engine.updateEditorSource(source),
    surface: 'other',
    aiUnavailableNote: 'The restyle buttons above still work.',
  });
  useEffect(
    () => () => {
      explainControllerRef.current?.abort();
      explainControllerRef.current = null;
    },
    [],
  );

  const handleApplyMutation = useCallback(
    async (style: PresetMutationStyle) => {
      if (!currentSource) return;
      actionRunRef.current += 1;
      setState('refining');
      const label = restyleLabel(style);
      setAnalysis(null);
      clearFailure();
      begin(`Applying ${label}`);
      ui.setStatusMessage(`Applying ${label}…`);
      try {
        const mutatedSource = mutatePresetStyle(currentSource, style);
        propose(label, currentSource, mutatedSource, `Applied ${label}.`, {
          kind: 'restyle',
          prompt: label,
          provider: 'This browser',
        });
        end('done');
      } catch (err) {
        const error = err as Error;
        setResponse(`Could not apply ${label}: ${error.message}`);
        end('failed');
      }
      // Cleanup after the catch rather than in a `finally` clause: React
      // Compiler cannot lower try/finally yet, and one unparsable function
      // skips the whole file. The catch swallows everything, so this runs on
      // both paths exactly as the finally did.
      setState('idle');
      ui.setStatusMessage(null);
    },
    [begin, clearFailure, currentSource, end, propose, setResponse, ui],
  );

  const runRefine = async (wanted: string) => {
    if (!wanted.trim() || !currentSource) return;
    actionRunRef.current += 1;
    const runId = actionRunRef.current;
    supersede();
    explainControllerRef.current?.abort();
    explainControllerRef.current = null;
    setState('refining');
    setAnalysis(null);
    ui.setStatusMessage('Refining preset…');
    begin('Sending the change to the AI model');
    const outcome = await describeChange(wanted.trim());
    if (actionRunRef.current !== runId || outcome === 'superseded') return;
    if (outcome === 'cancelled') {
      end('cancelled');
    } else if (outcome === 'failed') {
      end('failed');
    } else {
      step('Waiting for review');
      end('done');
    }
    setState('idle');
    ui.setStatusMessage(null);
  };

  const handleRefine = () => runRefine(instruction);

  const handleExplain = useCallback(async () => {
    if (!currentSource) return;
    actionRunRef.current += 1;
    const runId = actionRunRef.current;
    supersede();
    explainControllerRef.current?.abort();
    const controller = new AbortController();
    explainControllerRef.current = controller;
    setState('explaining');
    clearFailure();
    begin('Reading the equations');
    ui.setStatusMessage('Reading the equations…');
    // The remote attempt is an inner function so its `throw` (a non-ok
    // response becomes an error to trigger the local fallback) stays out of
    // the handler React Compiler parses — a throw inside try is not lowered
    // yet, and one unparsable function skips the whole file.
    const remoteExplain = async () => {
      // 1. Try remote model if configured
      const res = await fetch('/api/refine-preset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentSource,
          instruction: 'explain this preset',
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`Server status ${res.status}`);
      const data = await res.json();
      if (actionRunRef.current !== runId) return;
      const explanation = data.explanation || data.message || null;
      setResponse(explanation);
      recordAiRun({
        kind: 'explain',
        prompt: 'Explain this preset',
        provider: 'Stims AI model',
        summary: String(explanation ?? 'Explained the preset.').slice(0, 120),
        status: 'done',
      });
    };
    try {
      await remoteExplain();
      if (actionRunRef.current !== runId) return;
      if (controller.signal.aborted) {
        setResponse('Cancelled.');
        end('cancelled');
      } else {
        step('Summarising the explanation');
        end('done');
      }
    } catch (err) {
      if (actionRunRef.current !== runId) return;
      if (controller.signal.aborted) {
        setResponse('Cancelled.');
        end('cancelled');
      } else {
        console.debug(
          'Remote explain failed, falling back to local AST analysis:',
          err,
        );
        // 2. Local fallback: a summary read from the equations themselves
        step('Local analysis (AI unavailable)');
        const mathAnalysis = analyzePresetMath(currentSource);
        setAnalysis(mathAnalysis);
        setResponse(
          `The AI service did not answer, so this comes from reading the equations in this browser. ${mathAnalysis.summary}`,
        );
        recordAiRun({
          kind: 'explain',
          prompt: 'Explain this preset',
          provider: 'This browser',
          summary: mathAnalysis.summary.slice(0, 120),
          status: 'done',
        });
        end('done');
      }
    }
    // Cleanup after the catch rather than in a `finally` clause — the catch
    // is itself the recovery path, so this runs on both branches exactly as
    // the finally did, and the file stays React Compiler-parseable.
    if (actionRunRef.current !== runId) return;
    setState('idle');
    ui.setStatusMessage(null);
  }, [
    begin,
    clearFailure,
    currentSource,
    end,
    setResponse,
    step,
    supersede,
    ui,
  ]);

  const handleCancel = () => {
    if (state === 'refining') {
      cancel();
    } else if (state === 'explaining') {
      explainControllerRef.current?.abort();
    }
  };

  /** Stops whatever is in flight before history replaces the source. */
  const interruptForHistory = () => {
    actionRunRef.current += 1;
    supersede();
    explainControllerRef.current?.abort();
    explainControllerRef.current = null;
    end('cancelled');
    setState('idle');
    ui.setStatusMessage(null);
  };

  const contextItems = [
    {
      id: 'preset',
      label: currentSource
        ? engine.selectedPreset?.title
          ? `Current preset: ${engine.selectedPreset.title}`
          : 'Current preset code'
        : 'No preset loaded',
    },
    ...(instruction.trim()
      ? [{ id: 'instruction', label: 'Your instruction' }]
      : []),
  ];

  return (
    <div className="stims-shell__refine-panel">
      <p className="stims-shell__meta-copy">
        Restyle the preset in one click, describe a change for the AI to make,
        or get a summary of what its equations do.
      </p>

      <div className="stims-shell__refine-mutations">
        {PRESET_MUTATION_STYLES.map((m) => (
          <button
            key={m.id}
            type="button"
            className="stims-shell__refine-btn stims-shell__refine-btn--secondary stims-shell__refine-btn--chip"
            onClick={() => void handleApplyMutation(m.id)}
            disabled={state !== 'idle' || !currentSource}
          >
            {m.label}
          </button>
        ))}
      </div>

      <div className="stims-shell__refine-input">
        <label htmlFor="refine-instruction" className="stims-shell__sr-only">
          Describe how to change the preset
        </label>
        <textarea
          ref={instructionRef}
          id="refine-instruction"
          className="stims-shell__refine-textarea"
          placeholder="e.g., make it more blue, add slow rotation, increase bass reactivity"
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => {
            if (
              (e.metaKey || e.ctrlKey) &&
              e.key === 'Enter' &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              void handleRefine();
            }
          }}
          rows={3}
          disabled={state !== 'idle'}
        />
        {!instruction.trim() ? (
          <AiSuggestionChips
            label="Try"
            suggestions={REFINE_SUGGESTIONS}
            onPick={(suggestion) => setInstruction(suggestion)}
          />
        ) : null}
        <AiContextChips items={contextItems} />
      </div>

      <div className="stims-shell__refine-actions">
        <button
          type="button"
          className="stims-shell__refine-btn"
          onClick={() => void handleRefine()}
          disabled={state !== 'idle' || !instruction.trim()}
        >
          {state === 'refining' ? 'Refining…' : 'Refine with AI'}
        </button>
        <button
          type="button"
          className="stims-shell__refine-btn stims-shell__refine-btn--secondary"
          onClick={() => void handleExplain()}
          disabled={state !== 'idle' || !currentSource}
        >
          {state === 'explaining' ? 'Reading…' : 'Explain with AI'}
        </button>
        {state !== 'idle' ? (
          <button
            type="button"
            className="stims-shell__refine-btn stims-shell__refine-btn--secondary"
            onClick={handleCancel}
          >
            Stop
          </button>
        ) : null}
      </div>

      <AiRunTrace steps={steps} />

      {proposal ? (
        <ProposalReview
          proposal={proposal}
          onApply={apply}
          onDiscard={discard}
        />
      ) : null}

      {failure ? (
        <AiFailureCard
          message={failure.message}
          prompt={failure.prompt}
          onRetry={() => void runRefine(failure.prompt)}
          onEdit={() => instructionRef.current?.focus()}
        />
      ) : null}

      {response && !failure && (
        <div
          className="stims-shell__refine-response"
          role="status"
          aria-live="polite"
        >
          {response}
        </div>
      )}

      {analysis && (
        <div className="stims-shell__refine-analysis">
          <div className="stims-shell__refine-analysis-title">
            What the equations do
          </div>
          <div>
            • <b>Motion:</b> {analysis.motion.description}
          </div>
          <div>
            • <b>Color:</b> {analysis.colors.description}
          </div>
          <div>
            • <b>Audio:</b> {analysis.audioReactivity.description}
          </div>
          {analysis.tags.length > 0 && (
            <div className="stims-shell__refine-analysis-tags">
              • <b>Tags:</b> {analysis.tags.join(', ')}
            </div>
          )}
        </div>
      )}

      <AiHistoryList
        entries={history}
        onRestore={(entry) => {
          if (!entry.source) return;
          interruptForHistory();
          engine.updateEditorSource(entry.source);
        }}
        onRevert={(entry) => {
          if (!entry.base) return;
          interruptForHistory();
          engine.updateEditorSource(entry.base);
        }}
        onClear={clearAiHistory}
      />
    </div>
  );
}
