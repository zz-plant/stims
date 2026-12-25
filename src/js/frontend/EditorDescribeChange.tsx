import { useRef, useState } from 'react';
import { AiFailureCard, AiRunTrace, useAiSteps } from './ai-run-trace.tsx';
import { ProposalReview, usePresetProposal } from './preset-proposal.tsx';

/**
 * Describe a change in words, from the editor itself.
 *
 * The AI tools sat in a menu row people rarely reached, while the editor is
 * where they already are when they want a change they cannot write. One row:
 * it sits above the code, and every row here is a line of code not shown.
 */
export function EditorDescribeChange({
  source,
  onChange,
}: {
  source: string;
  onChange: (source: string) => void;
}) {
  const [instruction, setInstruction] = useState('');
  const [asking, setAsking] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const askingRef = useRef(false);
  const runRef = useRef(0);
  const { steps, begin, step, end } = useAiSteps();
  const change = usePresetProposal({
    currentSource: source,
    applySource: onChange,
    surface: 'editor',
    aiUnavailableNote: 'You can still edit the code directly.',
  });

  const runDescribe = async (wanted: string) => {
    if (!wanted || !source || askingRef.current) return;
    askingRef.current = true;
    const runId = runRef.current + 1;
    runRef.current = runId;
    setAsking(true);
    begin('Sending the change to the AI model');
    const outcome = await change.describeChange(wanted);
    // A newer run owns the state now; this late answer must not touch it.
    if (runRef.current !== runId) return;
    if (outcome === 'superseded') {
      askingRef.current = false;
      setAsking(false);
      return;
    }
    if (outcome === 'cancelled') {
      end('cancelled');
    } else if (outcome === 'failed') {
      end('failed');
    } else {
      step('Waiting for review');
      end('done');
    }
    askingRef.current = false;
    setAsking(false);
  };

  const submit = async () => {
    const wanted = instruction.trim();
    if (!wanted || !source || askingRef.current) return;
    await runDescribe(wanted);
  };

  return (
    <section className="stims-editor-describe" aria-label="Describe a change">
      <form
        className="stims-editor-describe__row"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <input
          ref={inputRef}
          type="text"
          className="stims-editor-describe__input"
          aria-label="Describe a change for the AI to make"
          placeholder="Describe a change: more blue, slower spin…"
          value={instruction}
          disabled={asking}
          onChange={(event) => setInstruction(event.target.value)}
        />
        <button
          type="submit"
          className="stims-editor-describe__submit"
          disabled={asking || !instruction.trim() || !source}
        >
          {asking ? 'Refining…' : 'Refine with AI'}
        </button>
        {asking ? (
          <button
            type="button"
            className="stims-editor-describe__submit"
            onClick={change.cancel}
          >
            Stop
          </button>
        ) : null}
      </form>
      {/* Said once there is something to send, not on every open. */}
      {instruction.trim() ? (
        <p className="stims-editor-describe__note">
          Sends this preset’s code to the AI model. You review the change before
          it applies.
        </p>
      ) : null}
      {change.proposal ? (
        <ProposalReview
          proposal={change.proposal}
          onApply={() => {
            change.apply();
            setInstruction('');
          }}
          onDiscard={change.discard}
        />
      ) : null}
      <AiRunTrace steps={steps} title="Describe run" />
      {change.failure ? (
        <AiFailureCard
          message={change.failure.message}
          prompt={change.failure.prompt}
          onRetry={() => {
            if (change.failure) void runDescribe(change.failure.prompt);
          }}
          onEdit={() => inputRef.current?.focus()}
        />
      ) : null}
      {change.response && !change.failure ? (
        <p className="stims-editor-describe__note" role="status">
          {change.response}
        </p>
      ) : null}
    </section>
  );
}
