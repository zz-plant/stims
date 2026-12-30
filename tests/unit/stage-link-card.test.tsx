import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { StageLinkCard } from '../../src/js/frontend/StageLinkCard.tsx';
import { StageWords } from '../../src/js/frontend/StageWords.tsx';
import { readStageLinkBase } from '../../src/js/frontend/stage-link/link-address.ts';
import {
  getStageLinkState,
  noteLinkAction,
  noteLinkShow,
  offerStageLink,
  resetStageLinkForTests,
  setLinkPerformer,
} from '../../src/js/frontend/stage-link/session.ts';
import {
  askStage,
  clearStageWords,
  closeQuestion,
  showWords,
} from '../../src/js/frontend/stage-link/stage-words.ts';
import { renderWorkspace } from '../frontend-harness.tsx';
import { flushTasks, replaceProperty } from '../test-helpers.ts';

class TabSocket {
  static readonly OPEN = 1;
  static opened: TabSocket[] = [];
  readyState = 1;
  sent: string[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    TabSocket.opened.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  say(message: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

let restoreSocket: () => void;
let ended: number;
let performed: unknown[];
let pauses: number;
let replays: number;
let view: ReturnType<typeof renderWorkspace> | null = null;

beforeEach(() => {
  resetStageLinkForTests();
  TabSocket.opened = [];
  ended = 0;
  performed = [];
  pauses = 0;
  replays = 0;
  restoreSocket = replaceProperty(globalThis, 'WebSocket', TabSocket);
  setLinkPerformer({
    begin: async () => {},
    end: () => {
      ended += 1;
    },
    perform: async (command) => {
      performed.push(command);
      return { ok: false, refusal: 'not-ready' };
    },
    pauseChanged: () => {
      pauses += 1;
    },
    replayShow: async () => {
      replays += 1;
    },
  });
});

afterEach(() => {
  view?.dispose();
  view = null;
  resetStageLinkForTests();
  restoreSocket();
});

const text = () => view?.container.textContent ?? '';
const press = async (label: string) => {
  const button = [...(view?.container.querySelectorAll('button') ?? [])].find(
    (candidate) => candidate.textContent?.includes(label),
  );
  if (!button) throw new Error(`no button "${label}" in: ${text()}`);
  await act(async () => {
    button.click();
    await flushTasks();
  });
};
const hear = (message: Record<string, unknown>) =>
  act(async () => {
    TabSocket.opened.at(-1)?.say(message);
    await flushTasks();
  });

async function openWithCode(card = <StageLinkCard />) {
  view = renderWorkspace(card);
  act(() => offerStageLink());
  await press('Get a code');
  await hear({
    type: 'code',
    code: 'k7qf2mpa',
    expiresAt: Date.now() + 600_000,
    resumeKey: 'r',
  });
}

describe('letting an AI play here', () => {
  test('nothing connects until the visitor presses the button', async () => {
    view = renderWorkspace(<StageLinkCard />);
    expect(text()).toBe('');
    act(() => offerStageLink());
    expect(text()).toContain('Let your AI play here');
    expect(TabSocket.opened).toHaveLength(0);
    await press('Not now');
    expect(text()).toBe('');
    expect(TabSocket.opened).toHaveLength(0);
  });

  test('shows the code, and takes no command before it is used', async () => {
    await openWithCode();
    expect(text()).toContain('K7QF-2MPA');
    await hear({
      type: 'command',
      v: 1,
      id: '1',
      command: { action: 'check' },
    });
    expect(performed).toEqual([]);
  });

  test('connected, it can be paused and disconnected in one press', async () => {
    await openWithCode();
    await hear({ type: 'connected', endsAt: 0 });
    expect(text()).not.toContain('K7QF');
    await hear({
      type: 'command',
      v: 1,
      id: '7',
      command: { action: 'check' },
    });
    expect(performed).toEqual([{ action: 'check' }]);
    expect(TabSocket.opened[0]?.sent.at(-1)).toContain('"id":"7"');

    await press('Pause AI');
    expect(getStageLinkState().paused).toBe(true);
    await press('Let it go on');
    expect(getStageLinkState().paused).toBe(false);

    await press('Disconnect');
    expect(TabSocket.opened[0]?.sent.at(-1)).toBe('{"type":"stop"}');
    expect(TabSocket.opened[0]?.readyState).toBe(3);
    expect(ended).toBe(1);
    expect(text()).toBe('');
  });

  test('says why it ended and offers another code', async () => {
    await openWithCode();
    await hear({ type: 'ended', reason: 'code-expired' });
    expect(text()).toContain('no longer works');
    expect(text()).toContain('Get a new code');
  });
});

describe('a show on the card', () => {
  test('names it and its picture, tells the show of a pause, and offers it again', async () => {
    const card = (
      <StageLinkCard picture={{ title: 'Ocean', byline: 'Geiss' }} />
    );
    await openWithCode(card);
    await hear({ type: 'connected', endsAt: 0 });
    act(() => {
      noteLinkAction('“Night Off”');
      noteLinkShow({ title: 'Night Off', state: 'playing' });
    });
    expect(text()).toContain('“Night Off”');
    expect(text()).toContain('Ocean by Geiss');
    await press('Pause AI');
    expect(pauses).toBe(1);
    act(() => noteLinkShow({ title: 'Night Off', state: 'held' }));
    expect(text()).toContain('The show is paused');
    await press('Let it go on');
    expect(pauses).toBe(2);
    act(() => noteLinkShow({ title: 'Night Off', state: 'finished' }));
    expect(text()).not.toContain('Ocean by Geiss');
    await press('Play it again');
    expect(replays).toBe(1);
  });
});

describe('words over the picture', () => {
  afterEach(() => act(() => clearStageWords()));

  test('are text, whatever is in them', () => {
    view = renderWorkspace(<StageWords />);
    act(() => {
      showWords('title', '<img src=x onerror=alert(1)>');
      showWords('line', '<a href="/">press</a>');
    });
    expect(text()).toContain('<img src=x onerror=alert(1)>');
    expect(view.container.querySelector('img, a')).toBeNull();
  });

  test('a countdown is one block, so its backing does not blink', () => {
    view = renderWorkspace(<StageWords />);
    act(() => void showWords('count', '3'));
    const block = view.container.querySelector('[data-stage-words] p + p');
    expect(block?.textContent).toBe('3');
    act(() => void showWords('count', '2'));
    expect(view.container.querySelector('[data-stage-words] p + p')).toBe(
      block,
    );
    expect(block?.textContent).toBe('2');
  });

  test('a question takes a press or a number key until it closes', async () => {
    const picked: number[] = [];
    view = renderWorkspace(<StageWords />);
    act(() =>
      askStage({
        question: 'Where to?',
        choices: ['Sea', 'Sky'],
        seconds: 9,
        onPick: (choice) => picked.push(choice),
      }),
    );
    await press('Sky');
    const key = (value: string) =>
      act(() => {
        window.dispatchEvent(
          Object.assign(new Event('keydown', { cancelable: true }), {
            key: value,
          }),
        );
      });
    key('1');
    key('3');
    expect(picked).toEqual([1, 0]);
    act(() => closeQuestion(0));
    key('2');
    expect(picked).toEqual([1, 0]);
    const chosen = view.container.querySelector('[aria-pressed="true"]');
    expect(chosen?.textContent).toContain('Sea');
    expect(chosen?.hasAttribute('disabled')).toBe(true);
  });
});

describe('where the link goes', () => {
  test('only a page on this machine can be pointed at another relay', () => {
    const base = (hostname: string) =>
      readStageLinkBase({ hostname, search: '?stageLinkPort=8787' });
    expect(base('localhost')).toBe('ws://localhost:8787');
    expect(base('toil.fyi')).toBe('wss://stims-sync.kanavj.workers.dev');
    expect(
      readStageLinkBase({
        hostname: 'localhost',
        search: '?stageLinkPort=80@evil.example',
      }),
    ).toBe('wss://stims-sync.kanavj.workers.dev');
  });

  test('the site’s security policy lets the page reach it', () => {
    // `https:` in connect-src does not cover wss:, so a missing entry blocks
    // both this and watch parties, and only on the deployed site.
    const headers = readFileSync('public/_headers', 'utf8');
    const policies = headers.match(/connect-src [^;]+/g) ?? [];
    expect(policies.length).toBeGreaterThan(0);
    const relay = readStageLinkBase({ hostname: 'toil.fyi', search: '' });
    for (const policy of policies) {
      expect(policy.split(' ')).toContain(relay);
    }
  });
});
