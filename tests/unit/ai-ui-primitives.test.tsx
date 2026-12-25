import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { act } from 'react';
import {
  clearAiHistory,
  getAiHistory,
  markAiRunApplied,
  recordAiRun,
  resetAiHistoryForTests,
} from '../../src/js/frontend/ai-history.ts';
import { EditorDescribeChange } from '../../src/js/frontend/EditorDescribeChange.tsx';
import { createEmptyEngineSnapshot } from '../../src/js/frontend/engine/engine-snapshot.ts';
import { RefinePanel } from '../../src/js/frontend/RefinePanel.tsx';
import { SynthesizePanel } from '../../src/js/frontend/SynthesizePanel.tsx';
import { renderWorkspace } from '../frontend-harness.tsx';

const realFetch = globalThis.fetch;

const SOURCE = [
  'title=Alpha',
  'zoom=1.000',
  'rot=0.000',
  'wave_r=0.5',
  'per_frame_1=q1 = bass;',
].join('\n');

beforeEach(() => {
  resetAiHistoryForTests();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  resetAiHistoryForTests();
});

function buttonNamed(container: HTMLElement, name: string) {
  return [...container.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === name,
  );
}

function typeInto(
  field: HTMLTextAreaElement | HTMLInputElement,
  value: string,
) {
  const proto =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function abortableHangingFetch() {
  const calls: RequestInit[] = [];
  const fetchMock = mock((_url: string, init?: RequestInit) => {
    calls.push(init ?? {});
    return new Promise<Response>((_resolve, reject) => {
      const abort = () => {
        const error = new Error('Aborted');
        error.name = 'AbortError';
        reject(error);
      };
      if (init?.signal?.aborted) {
        abort();
        return;
      }
      init?.signal?.addEventListener('abort', abort, { once: true });
    });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return { fetchMock, calls };
}

async function waitForCondition(check: () => boolean, label: string) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (check()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`Condition not met: ${label}`);
}

describe('AI run history store', () => {
  test('keeps the newest 20 runs and marks applied entries', () => {
    for (let index = 0; index < 25; index += 1) {
      recordAiRun({
        kind: 'generate',
        prompt: `prompt ${index}`,
        provider: 'Hosted model',
        summary: 'done',
        status: 'done',
      });
    }
    const history = getAiHistory();
    expect(history.length).toBe(20);
    expect(history[0]?.prompt).toBe('prompt 24');
    const id = history[0]?.id ?? '';
    markAiRunApplied(id);
    expect(getAiHistory()[0]?.applied).toBe(true);
    clearAiHistory();
    expect(getAiHistory().length).toBe(0);
  });
});

describe('Refine panel AI primitives', () => {
  test('a suggestion chip fills the prompt and a cancelled run leaves nothing behind', async () => {
    const { fetchMock } = abortableHangingFetch();
    const updateEditorSource = mock((_source: string) => {});
    const rendered = renderWorkspace(<RefinePanel />, {
      engine: { updateEditorSource },
      snapshot: { ...createEmptyEngineSnapshot(), currentSource: SOURCE },
    });
    try {
      const chip = buttonNamed(rendered.container, 'more blue');
      expect(chip).toBeDefined();
      await act(async () => {
        chip?.click();
      });
      const textarea = rendered.container.querySelector<HTMLTextAreaElement>(
        '#refine-instruction',
      );
      expect(textarea?.value).toBe('more blue');

      await act(async () => {
        buttonNamed(rendered.container, 'Refine with AI')?.click();
      });
      await waitForCondition(
        () => buttonNamed(rendered.container, 'Stop') !== undefined,
        'Stop button while refining',
      );
      await act(async () => {
        buttonNamed(rendered.container, 'Stop')?.click();
      });
      await waitForCondition(
        () => rendered.text().includes('Cancelled.'),
        'cancelled status',
      );
      expect(fetchMock).toHaveBeenCalled();
      expect(updateEditorSource).not.toHaveBeenCalled();
      expect(
        rendered.container.querySelector('.stims-shell__refine-proposal'),
      ).toBeNull();
    } finally {
      rendered.dispose();
    }
  });

  test('applied edits land in history and can be reverted', async () => {
    const updateEditorSource = mock((_source: string) => {});
    const rendered = renderWorkspace(<RefinePanel />, {
      engine: { updateEditorSource },
      snapshot: { ...createEmptyEngineSnapshot(), currentSource: SOURCE },
    });
    try {
      await act(async () => {
        buttonNamed(rendered.container, 'Neon')?.click();
      });
      await act(async () => {
        buttonNamed(rendered.container, 'Apply')?.click();
      });
      expect(updateEditorSource).toHaveBeenCalledTimes(1);
      expect(rendered.text()).toContain('Recent AI runs');
      const revert = buttonNamed(rendered.container, 'Revert');
      expect(revert).toBeDefined();
      await act(async () => {
        revert?.click();
      });
      expect(updateEditorSource).toHaveBeenCalledTimes(2);
      expect(updateEditorSource.mock.calls[1]?.[0]).toBe(SOURCE);
    } finally {
      rendered.dispose();
    }
  });

  test('a failed run keeps the prompt and retries', async () => {
    const fetchMock = mock(async () => new Response('nope', { status: 500 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const rendered = renderWorkspace(<RefinePanel />, {
      engine: { updateEditorSource: mock(() => {}) },
      snapshot: { ...createEmptyEngineSnapshot(), currentSource: SOURCE },
    });
    try {
      const textarea = rendered.container.querySelector<HTMLTextAreaElement>(
        '#refine-instruction',
      );
      await act(async () => {
        if (textarea) typeInto(textarea, 'something no keyword matches');
      });
      await act(async () => {
        buttonNamed(rendered.container, 'Refine with AI')?.click();
      });
      await waitForCondition(
        () => rendered.container.querySelector('.stims-ai-failure') !== null,
        'failure card',
      );
      expect(rendered.text()).toContain('AI is unavailable');
      expect(rendered.text()).toContain('something no keyword matches');
      const callsBefore = fetchMock.mock.calls.length;
      await act(async () => {
        buttonNamed(rendered.container, 'Retry')?.click();
      });
      await waitForCondition(
        () => fetchMock.mock.calls.length > callsBefore,
        'retry request',
      );
    } finally {
      rendered.dispose();
    }
  });
});

describe('AI action races', () => {
  test('a late failure from a stopped generation cannot clobber the next one', async () => {
    const pending: Deferred<Response>[] = [];
    const fetchMock = mock((_url: string, _init?: RequestInit) => {
      const request = deferred<Response>();
      pending.push(request);
      return request.promise;
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const rendered = renderWorkspace(<SynthesizePanel />, {
      engine: { importPresetFiles: mock(async () => {}) },
    });
    try {
      const textarea =
        rendered.container.querySelector<HTMLTextAreaElement>('textarea');
      await act(async () => {
        if (textarea) typeInto(textarea, 'deep ocean');
      });
      await act(async () => {
        buttonNamed(rendered.container, 'Generate and play')?.click();
      });
      await waitForCondition(
        () => pending.length >= 3,
        'first generation requests',
      );
      await act(async () => {
        buttonNamed(rendered.container, 'Stop')?.click();
      });
      await waitForCondition(
        () =>
          buttonNamed(rendered.container, 'Generate and play') !== undefined,
        'Generate button after stop',
      );
      await act(async () => {
        buttonNamed(rendered.container, 'Generate and play')?.click();
      });
      await waitForCondition(
        () => pending.length >= 6,
        'second generation requests',
      );

      // The first run's network calls fail late, after the second started.
      await act(async () => {
        for (const request of pending.slice(0, 3)) {
          request.reject(new Error('late failure'));
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(rendered.text()).not.toContain('Could not generate');
      expect(rendered.text()).not.toContain('Generation cancelled.');
      expect(rendered.text()).toContain('Generating with the hosted model');
      expect(buttonNamed(rendered.container, 'Generating…')).toBeDefined();
      expect(getAiHistory().length).toBe(0);
    } finally {
      rendered.dispose();
    }
  });

  test('restoring history cancels an in-flight refine and ignores its late answer', async () => {
    recordAiRun({
      kind: 'generate',
      prompt: 'old prompt',
      provider: 'Hosted model',
      summary: 'Restored run',
      status: 'done',
      source: 'title=Restored\nzoom=1.000',
    });
    const pending = deferred<Response>();
    const fetchMock = mock(() => pending.promise);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const updateEditorSource = mock((_source: string) => {});
    const rendered = renderWorkspace(<RefinePanel />, {
      engine: { updateEditorSource },
      snapshot: { ...createEmptyEngineSnapshot(), currentSource: SOURCE },
    });
    try {
      const textarea = rendered.container.querySelector<HTMLTextAreaElement>(
        '#refine-instruction',
      );
      await act(async () => {
        if (textarea) typeInto(textarea, 'more blue');
      });
      await act(async () => {
        buttonNamed(rendered.container, 'Refine with AI')?.click();
      });
      await waitForCondition(
        () => buttonNamed(rendered.container, 'Stop') !== undefined,
        'refine in flight',
      );
      await act(async () => {
        buttonNamed(rendered.container, 'Restore')?.click();
      });
      expect(updateEditorSource).toHaveBeenCalledTimes(1);
      expect(updateEditorSource.mock.calls[0]?.[0]).toBe(
        'title=Restored\nzoom=1.000',
      );
      await act(async () => {
        pending.resolve(
          new Response(
            JSON.stringify({
              milkSource: ['title=Alpha', 'zoom=2.000', 'rot=0.000'].join('\n'),
            }),
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(
        rendered.container.querySelector('.stims-shell__refine-proposal'),
      ).toBeNull();
      expect(rendered.text()).not.toContain('Review the change');
      expect(getAiHistory().length).toBe(1);
      expect(updateEditorSource).toHaveBeenCalledTimes(1);
    } finally {
      rendered.dispose();
    }
  });

  test('a second submit from the editor is ignored while the first is in flight', async () => {
    const pending = deferred<Response>();
    const fetchMock = mock(() => pending.promise);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const onChange = mock((_source: string) => {});
    const rendered = renderWorkspace(
      <EditorDescribeChange source={SOURCE} onChange={onChange} />,
    );
    try {
      const input = rendered.container.querySelector<HTMLInputElement>(
        '.stims-editor-describe__input',
      );
      await act(async () => {
        if (input) typeInto(input, 'zoom in');
      });
      await act(async () => {
        const form = rendered.container.querySelector('form');
        form?.dispatchEvent(
          new window.Event('submit', { bubbles: true, cancelable: true }),
        );
        form?.dispatchEvent(
          new window.Event('submit', { bubbles: true, cancelable: true }),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await act(async () => {
        pending.resolve(
          new Response(
            JSON.stringify({
              milkSource: ['title=Alpha', 'zoom=1.500', 'rot=0.000'].join('\n'),
            }),
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(
        rendered.container.querySelector('.stims-shell__refine-diff'),
      ).not.toBeNull();
    } finally {
      rendered.dispose();
    }
  });
});

describe('Synthesize panel AI primitives', () => {
  test('starter and follow-up chips fill and extend the prompt', async () => {
    const rendered = renderWorkspace(<SynthesizePanel />);
    try {
      const starter = buttonNamed(
        rendered.container,
        'slow pulsing neon rings',
      );
      expect(starter).toBeDefined();
      await act(async () => {
        starter?.click();
      });
      const textarea =
        rendered.container.querySelector<HTMLTextAreaElement>('textarea');
      expect(textarea?.value).toBe('slow pulsing neon rings');
      const followUp = buttonNamed(rendered.container, 'more contrast');
      expect(followUp).toBeDefined();
      await act(async () => {
        followUp?.click();
      });
      expect(textarea?.value).toBe('slow pulsing neon rings, more contrast');
    } finally {
      rendered.dispose();
    }
  });

  test('the composer lists what the request will carry', () => {
    const rendered = renderWorkspace(<SynthesizePanel />);
    try {
      const text = rendered.text();
      expect(text).toContain('Destination:');
      expect(text).toContain('Palette: Auto-detect');
      expect(text).toContain('Intensity 1.0');
      expect(text).toContain('Beat reactivity 1.0');
    } finally {
      rendered.dispose();
    }
  });

  test('Stop cancels an in-flight generation and does not load a preset', async () => {
    const { fetchMock } = abortableHangingFetch();
    const importPresetFiles = mock(async () => {});
    const rendered = renderWorkspace(<SynthesizePanel />, {
      engine: { importPresetFiles },
    });
    try {
      const textarea =
        rendered.container.querySelector<HTMLTextAreaElement>('textarea');
      await act(async () => {
        if (textarea) typeInto(textarea, 'deep ocean');
      });
      await act(async () => {
        buttonNamed(rendered.container, 'Generate and play')?.click();
      });
      await waitForCondition(
        () => fetchMock.mock.calls.length > 0,
        'generation request',
      );
      await waitForCondition(
        () => buttonNamed(rendered.container, 'Stop') !== undefined,
        'Stop button while generating',
      );
      await act(async () => {
        buttonNamed(rendered.container, 'Stop')?.click();
      });
      await waitForCondition(
        () => rendered.text().includes('Generation cancelled.'),
        'cancelled status',
      );
      expect(importPresetFiles).not.toHaveBeenCalled();
      expect(getAiHistory().length).toBe(0);
      expect(
        rendered.container.querySelector('.stims-ai-trace'),
      ).not.toBeNull();
    } finally {
      rendered.dispose();
    }
  });

  test('a failed generation shows a retry card with the prompt kept', async () => {
    const fetchMock = mock(async () => new Response('nope', { status: 500 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const rendered = renderWorkspace(<SynthesizePanel />, {
      engine: { importPresetFiles: mock(async () => {}) },
    });
    try {
      const textarea =
        rendered.container.querySelector<HTMLTextAreaElement>('textarea');
      await act(async () => {
        if (textarea) typeInto(textarea, 'glowing jellyfish');
      });
      await act(async () => {
        buttonNamed(rendered.container, 'Generate and play')?.click();
      });
      await waitForCondition(
        () => rendered.container.querySelector('.stims-ai-failure') !== null,
        'generation failure card',
      );
      expect(rendered.text()).toContain('glowing jellyfish');
      const callsBefore = fetchMock.mock.calls.length;
      await act(async () => {
        buttonNamed(rendered.container, 'Retry')?.click();
      });
      await waitForCondition(
        () => fetchMock.mock.calls.length > callsBefore,
        'generation retry',
      );
      expect(getAiHistory()[0]?.status).toBe('failed');
    } finally {
      rendered.dispose();
    }
  });
});
