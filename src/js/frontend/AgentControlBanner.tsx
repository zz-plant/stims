/**
 * The stage's "someone else is driving" banner: names the external agent,
 * lets the visitor pause or take back control, and asks before a destructive
 * command runs. Renders nothing until an external agent has acted.
 */
import {
  resolveAgentConfirmation,
  setAgentControlPaused,
  takeBackAgentControl,
  useAgentActivity,
} from './agent-activity.ts';

const SOURCE_WORD: Record<string, string> = {
  bridge: 'a connected page',
  embed: 'an embedding page',
  webmcp: 'an in-browser AI agent',
  mcp: 'the local MCP server',
};

export function AgentControlBanner() {
  const activity = useAgentActivity();
  if (!activity.active) return null;
  const pending = activity.pendingConfirmation;
  return (
    <div
      className="stims-agent-banner"
      data-paused={activity.paused ? 'true' : undefined}
      role="status"
      aria-live="polite"
    >
      {pending ? (
        <>
          <p className="stims-agent-banner__text">
            {SOURCE_WORD[pending.source] ?? 'an external agent'} wants to run{' '}
            <strong>{pending.label}</strong>. Allow it once?
          </p>
          <div className="stims-agent-banner__actions">
            <button
              type="button"
              className="stims-ai-btn"
              onClick={() => resolveAgentConfirmation(true)}
            >
              Allow once
            </button>
            <button
              type="button"
              className="stims-ai-btn stims-ai-btn--secondary"
              onClick={() => resolveAgentConfirmation(false)}
            >
              Deny
            </button>
          </div>
        </>
      ) : activity.paused ? (
        <>
          <p className="stims-agent-banner__text">
            Agent control paused. External agents cannot change the stage.
          </p>
          <div className="stims-agent-banner__actions">
            <button
              type="button"
              className="stims-ai-btn"
              onClick={() => setAgentControlPaused(false)}
            >
              Allow agent control
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="stims-agent-banner__text">
            {SOURCE_WORD[activity.lastSource ?? 'webmcp'] ?? 'An agent'} is
            controlling:{' '}
            <strong>{activity.lastLabel ?? activity.lastActionId}</strong>
          </p>
          <div className="stims-agent-banner__actions">
            <button
              type="button"
              className="stims-ai-btn stims-ai-btn--secondary"
              onClick={() => setAgentControlPaused(true)}
            >
              Pause
            </button>
            <button
              type="button"
              className="stims-ai-btn"
              onClick={takeBackAgentControl}
            >
              Take back
            </button>
          </div>
        </>
      )}
    </div>
  );
}
