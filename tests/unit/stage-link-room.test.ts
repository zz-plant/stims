import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from 'bun:test';
import {
  type LinkResult,
  linkDeadline,
  randomToken,
  STAGE_LINK_HOST,
} from '../../scripts/stage-link-room.ts';
import { LINK_LIMITS } from '../../src/js/core/stage-link/protocol.ts';
import {
  FakeLinkWorker,
  type FakeSocket,
  installWorkerGlobals,
  settle,
} from '../stage-link-fakes.ts';

const REPORT = {
  presetId: 'geiss-casino',
  stage: 'live',
  visible: true,
  music: { playing: false, instruments: [], level: 0 },
  controls: {},
  swaying: [],
  scenes: 0,
};

let removeGlobals: () => void;
let worker: FakeLinkWorker;

beforeAll(() => {
  removeGlobals = installWorkerGlobals();
});
afterAll(() => removeGlobals());
beforeEach(() => {
  worker = new FakeLinkWorker();
});
afterEach(() => {
  setSystemTime();
});

async function post(
  path: string,
  body: unknown,
  host = STAGE_LINK_HOST,
): Promise<LinkResult> {
  const response = await worker.fetch(
    new Request(`https://${host}${path}`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  );
  return (await response.json()) as LinkResult;
}

const connect = (code: unknown) =>
  post('/connect', { code, visitor: '203.0.113.7' });
const perform = (stage: unknown, command: unknown = { action: 'check' }) =>
  post('/perform', { stage, command });

async function waitingTab(): Promise<{ tab: FakeSocket; code: string }> {
  const { socket } = await worker.openTab();
  if (!socket) throw new Error('no socket');
  return { tab: socket, code: String(socket.last('code')?.code) };
}

/** A tab that answers every command. */
async function connectedTab() {
  const { tab, code } = await waitingTab();
  const result = await connect(code);
  if (!('stage' in result)) throw new Error('did not connect');
  tab.onmessage = (data) => {
    const message = JSON.parse(data);
    if (message.type === 'command') {
      tab.send(
        JSON.stringify({
          type: 'reply',
          id: message.id,
          reply: { ok: true, report: REPORT },
        }),
      );
    }
  };
  return { tab, code, stage: result.stage };
}

const gone = { ok: false, failure: 'gone' } as const;

describe('a code', () => {
  test('works once, and the key it gives then reaches the tab', async () => {
    const { tab, code, stage } = await connectedTab();
    expect(tab.last('connected')).toBeDefined();
    expect(await connect(code)).toEqual(gone);
    expect(
      await perform(stage, { action: 'stop', what: 'music' }),
    ).toMatchObject({
      ok: true,
      reply: { report: { presetId: 'geiss-casino' } },
    });
    expect(tab.last('command')).toMatchObject({
      v: 1,
      command: { action: 'stop', what: 'music' },
    });
  });

  test('a wrong one, an old one and one never given out look the same', async () => {
    const { tab, code } = await waitingTab();
    expect(await connect('aaaa-aaaa')).toEqual(gone);
    expect(await connect('not a code')).toEqual(gone);
    setSystemTime(Date.now() + LINK_LIMITS.codeLifetimeMs);
    expect(await connect(code)).toEqual(gone);
    expect(tab.last('connected')).toBeUndefined();
  });

  test('is not a key by itself, and a near miss is not one either', async () => {
    const { code, stage } = await connectedTab();
    expect(await perform(code)).toEqual(gone);
    expect(await perform(`${code}-aaaaaaaaaaaaaaaaaaaa`)).toEqual(gone);
    expect(await perform(stage.slice(0, -1))).toEqual(gone);
    expect(await perform('../../x')).toEqual(gone);
  });

  test('can be used while the phone it is on shows another app', async () => {
    const { tab, code } = await waitingTab();
    const resumeKey = tab.last('code')?.resumeKey;
    tab.close(1006);
    await settle();
    const result = await connect(code);
    expect(result.ok).toBe(true);
    const stage = 'stage' in result ? result.stage : '';
    expect(await perform(stage)).toEqual({ ok: false, failure: 'tab-away' });

    const back = await worker.openTab(
      `/api/stages/${code}/ws?resume=${resumeKey}`,
    );
    expect(back.socket?.last('connected')).toBeDefined();
  });
});

describe('ending', () => {
  test('closing the tab or pressing Disconnect ends it and leaves nothing stored', async () => {
    const closed = await connectedTab();
    closed.tab.close(1001);
    await settle();
    expect(await perform(closed.stage)).toEqual(gone);

    const stopped = await connectedTab();
    stopped.tab.send(JSON.stringify({ type: 'stop' }));
    await settle();
    expect(await perform(stopped.stage)).toEqual(gone);
    for (const { storage, alarmAt } of worker.objects.values()) {
      expect(storage.size).toBe(0);
      expect(alarmAt).toBeNull();
    }
  });

  test('a call waiting for the tab hears at once that it closed', async () => {
    const { tab, stage } = await connectedTab();
    tab.onmessage = null;
    const waiting = perform(stage);
    await settle();
    tab.close(1001);
    expect(await waiting).toEqual({ ok: false, failure: 'tab-away' });
  });

  test('a quiet link and a very long one both run out', () => {
    const record = {
      code: 'a',
      resumeKey: 'b',
      secret: 'c' as string | null,
      codeExpiresAt: 100,
      endsAt: LINK_LIMITS.sessionMs,
      lastCommandAt: 0,
      lostAt: null as number | null,
    };
    expect(linkDeadline(record)).toEqual({
      at: LINK_LIMITS.idleMs,
      reason: 'timed-out',
    });
    expect(
      linkDeadline({ ...record, lastCommandAt: LINK_LIMITS.sessionMs }).at,
    ).toBe(LINK_LIMITS.sessionMs);
    expect(linkDeadline({ ...record, lostAt: 0 }).at).toBe(
      LINK_LIMITS.resumeMs,
    );
    expect(linkDeadline({ ...record, secret: null, lostAt: 0 })).toEqual({
      at: 100,
      reason: 'code-expired',
    });
  });

  test('the alarm tells the tab why', async () => {
    const { tab, code } = await waitingTab();
    setSystemTime(Date.now() + LINK_LIMITS.codeLifetimeMs + 1);
    await worker.objects.get(code)?.link.alarm();
    expect(tab.last('ended')).toEqual({
      type: 'ended',
      reason: 'code-expired',
    });
  });
});

describe('the two doors', () => {
  test('pairing and playing answer only on the private host', async () => {
    const { code } = await waitingTab();
    const response = await worker.fetch(
      new Request('https://stims-sync.kanavj.workers.dev/connect', {
        method: 'POST',
        body: JSON.stringify({ code }),
      }),
    );
    expect(response.status).toBe(404);
    expect((await connect(code)).ok).toBe(true);
  });

  test('only Stims pages may open a link', async () => {
    const status = async (origin: string) =>
      (await worker.openTab('/api/stages/ws', origin)).status;
    expect(await status('https://toil.fyi')).toBe(101);
    expect(await status('https://b1-stims.kanavj.workers.dev')).toBe(101);
    for (const origin of [
      'https://evil.example',
      'https://toil.fyi.evil.example',
      'https://eviltoil.fyi',
      'https://stims.other.workers.dev',
      'null',
    ]) {
      expect(await status(origin)).toBe(403);
    }
  });

  test('a stranger with the code cannot take over the tab’s end', async () => {
    const { tab, code } = await waitingTab();
    const thief = await worker.openTab(`/api/stages/${code}/ws?resume=guess`);
    expect(thief.socket?.last('ended')).toBeDefined();
    expect(tab.readyState).toBe(1);
  });
});

describe('limits', () => {
  test('trying codes and opening links are each counted per caller', async () => {
    const keys: string[] = [];
    worker = new FakeLinkWorker({
      limit: async ({ key }) => {
        keys.push(key);
        return { success: false };
      },
    });
    expect(await connect('aaaaaaaa')).toMatchObject({ failure: 'too-fast' });
    expect((await worker.openTab()).status).toBe(429);
    expect(keys).toEqual(['connect:203.0.113.7', 'open:unknown']);
  });

  test('stops passing commands on past the rate, and refuses huge ones', async () => {
    const { tab, stage } = await connectedTab();
    expect(await perform(stage, 'x'.repeat(LINK_LIMITS.commandBytes))).toEqual({
      ok: false,
      failure: 'too-large',
    });
    for (let i = 0; i < LINK_LIMITS.commandsPerMinute; i += 1) {
      expect((await perform(stage)).ok).toBe(true);
    }
    const sent = tab.received.length;
    expect(await perform(stage)).toMatchObject({ failure: 'too-fast' });
    expect(tab.received.length).toBe(sent);
  });
});

test('codes use the whole alphabet and do not repeat', () => {
  const codes = Array.from({ length: 200 }, () => randomToken(8));
  expect(new Set(codes).size).toBe(200);
  expect(new Set(codes.join('')).size).toBe(31);
});
