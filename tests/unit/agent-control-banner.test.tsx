import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { AgentControlBanner } from '../../src/js/frontend/AgentControlBanner.tsx';
import {
  getAgentActivity,
  isAgentControlPaused,
  noteExternalAgentAction,
  requestAgentConfirmation,
  resetAgentActivityForTests,
  resolveAgentConfirmation,
  setAgentControlPaused,
} from '../../src/js/frontend/agent-activity.ts';
import {
  type AgentCoreSnapshot,
  type AgentStateProviders,
  installAgentStateGlobal,
  resetAgentStateForTests,
} from '../../src/js/frontend/agent-state.ts';
import { renderWorkspace } from '../frontend-harness.tsx';
import { paletteCommandSystem } from '../test-helpers.ts';

const CORE: AgentCoreSnapshot = {
  engineState: 'live',
  engineReady: true,
  liveMode: true,
  backend: 'webgl',
  panel: null,
  presetId: 'preset-a',
  presetTitle: 'Preset A',
  presetAuthor: 'Author A',
  catalogSize: 1,
  audioSource: null,
  playbackPaused: false,
  audioEnergy: null,
  autoplay: null,
  transition: { mode: null, blendDuration: null },
  shaderExecution: 'direct',
  appliedShaderExecution: 'direct',
};

let cleanup: (() => void) | null = null;

beforeEach(() => {
  resetAgentStateForTests();
});

afterEach(() => {
  cleanup?.();
  cleanup = null;
  resetAgentActivityForTests();
});

function installAgent() {
  const providers: AgentStateProviders = {
    getSnapshot: () => CORE,
    commands: paletteCommandSystem([
      { id: 'next-preset', label: 'Next preset', run: () => {} },
      { id: 'queue-clear', label: 'Clear queue', run: () => {} },
    ]),
    getTelemetry: () => ({ fps: 60, quality: null }) as never,
    selectPreset: () => {},
    resolvePresetId: () => null,
    getPresetIds: () => [],
    setField: () => {},
    getEditorSource: () => null,
    applyEditorSource: async () => null,
    setCrossfade: () => {},
    pinParameter: () => true,
    unpinParameter: () => true,
    getStageCanvas: () => null,
  };
  cleanup = installAgentStateGlobal(providers);
  const agent = window.__stims_agent;
  if (!agent) throw new Error('agent global was not installed');
  return agent;
}

function buttonNamed(container: HTMLElement, name: string) {
  return [...container.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === name,
  );
}

describe('Agent control banner', () => {
  test('renders nothing until an external agent acts', () => {
    const rendered = renderWorkspace(<AgentControlBanner />);
    try {
      expect(
        rendered.container.querySelector('.stims-agent-banner'),
      ).toBeNull();
      act(() => {
        noteExternalAgentAction('next-preset', 'Next preset', 'webmcp');
      });
      expect(rendered.text()).toContain('in-browser AI agent');
      expect(rendered.text()).toContain('Next preset');
    } finally {
      rendered.dispose();
    }
  });

  test('Pause stops external commands and Allow resumes them', async () => {
    const agent = installAgent();
    const rendered = renderWorkspace(<AgentControlBanner />);
    try {
      const first = await act(async () =>
        agent.run('next-preset', undefined, { source: 'webmcp' }),
      );
      expect(first.ok).toBe(true);
      expect(getAgentActivity().active).toBe(true);
      expect(getAgentActivity().lastActionId).toBe('next-preset');

      act(() => {
        buttonNamed(rendered.container, 'Pause')?.click();
      });
      expect(isAgentControlPaused()).toBe(true);
      const blocked = await act(async () =>
        agent.run('next-preset', undefined, { source: 'webmcp' }),
      );
      expect(blocked.ok).toBe(false);
      expect(blocked.error).toContain('paused');

      act(() => {
        buttonNamed(rendered.container, 'Allow agent control')?.click();
      });
      expect(isAgentControlPaused()).toBe(false);
      const allowed = await act(async () =>
        agent.run('next-preset', undefined, { source: 'webmcp' }),
      );
      expect(allowed.ok).toBe(true);
    } finally {
      rendered.dispose();
    }
  });

  test('Take back pauses control', () => {
    const rendered = renderWorkspace(<AgentControlBanner />);
    try {
      act(() => {
        noteExternalAgentAction('select-preset', 'Play a preset', 'mcp');
      });
      act(() => {
        buttonNamed(rendered.container, 'Take back control')?.click();
      });
      expect(isAgentControlPaused()).toBe(true);
      expect(rendered.text()).toContain('Agent control paused');
    } finally {
      rendered.dispose();
    }
  });

  test('a destructive external command waits for the visitor', async () => {
    const agent = installAgent();
    const rendered = renderWorkspace(<AgentControlBanner />);
    try {
      let pending!: ReturnType<typeof agent.run>;
      await act(async () => {
        pending = agent.run('queue-clear', undefined, { source: 'webmcp' });
        await Promise.resolve();
      });
      expect(rendered.text()).toContain('Clear queue');
      expect(rendered.text()).toContain('Allow it once?');
      act(() => {
        buttonNamed(rendered.container, 'Deny')?.click();
      });
      const denied = await act(async () => pending);
      expect(denied.ok).toBe(false);
      expect(denied.error).toContain('did not allow');

      let pendingAllow!: ReturnType<typeof agent.run>;
      await act(async () => {
        pendingAllow = agent.run('queue-clear', undefined, {
          source: 'webmcp',
        });
        await Promise.resolve();
      });
      act(() => {
        buttonNamed(rendered.container, 'Allow once')?.click();
      });
      const allowed = await act(async () => pendingAllow);
      expect(allowed.ok).toBe(true);
    } finally {
      rendered.dispose();
    }
  });

  test('pausing while a destructive command waits declines it', async () => {
    const pending = requestAgentConfirmation({
      actionId: 'queue-clear',
      label: 'Clear queue',
      source: 'webmcp',
    });
    setAgentControlPaused(true);
    expect(await pending).toBe(false);
    expect(getAgentActivity().pendingConfirmation).toBeNull();
    expect(isAgentControlPaused()).toBe(true);
  });

  test('pending confirmation resolves false when reset or declined', async () => {
    const pending = requestAgentConfirmation({
      actionId: 'queue-clear',
      label: 'Clear queue',
      source: 'mcp',
    });
    resolveAgentConfirmation(false);
    expect(await pending).toBe(false);
    const cancelled = requestAgentConfirmation({
      actionId: 'queue-clear',
      label: 'Clear queue',
      source: 'mcp',
    });
    resetAgentActivityForTests();
    expect(await cancelled).toBe(false);
  });
});
