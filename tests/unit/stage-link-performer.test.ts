import { beforeEach, describe, expect, jest, test } from 'bun:test';
import { playsOnScreen } from '../../scripts/mcp-preset-search.ts';
import type { FlashRiskLevel } from '../../src/js/core/sensory-profile.ts';
import {
  LINK_LIMITS,
  type StageReply,
} from '../../src/js/core/stage-link/protocol.ts';
import type { Score } from '../../src/js/core/stage-link/score.ts';
import type { PresetCatalogEntry } from '../../src/js/frontend/contracts.ts';
import type { MusicPlayer } from '../../src/js/frontend/stage-link/music-player.ts';
import {
  mayShowPreset,
  type PerformerDeps,
  StagePerformer,
  type StageView,
} from '../../src/js/frontend/stage-link/performer.ts';
import { getStageWords } from '../../src/js/frontend/stage-link/stage-words.ts';

function entry(
  id: string,
  flashRiskLevel?: FlashRiskLevel,
  bundledFile: string | undefined = `/${id}.milk`,
): PresetCatalogEntry {
  return {
    id,
    title: id,
    bundledFile,
    sensoryProfile: flashRiskLevel
      ? {
          flashRiskLevel,
          maxTransitionsPerSecondEstimate: 0,
          meanLuminance: 0.2,
          measuredAt: '2026-12-01T00:00:00.000Z',
        }
      : undefined,
  };
}

const CATALOG = [
  entry('calm', 'none'),
  entry('gentle', 'low'),
  entry('busy', 'medium'),
  entry('strobe', 'high'),
  entry('unmeasured'),
  { ...entry('mine', 'none'), bundledFile: undefined },
];

let view: StageView;
let clock: number;
let paused: boolean;
let listening: number;
let duringListen: () => void;
let played: Score[];
let playing: Score | null;
let stillOurs: boolean;
let sections: number;
let shown: string[];
let wrote: Array<[string, number]>;
let performer: StagePerformer;

function fakePlayer(): MusicPlayer {
  return {
    stream: {} as MediaStream,
    play: (score) => {
      played.push(score);
      playing = score;
      return 2;
    },
    stop: () => {
      playing = null;
    },
    report: () => ({
      playing: playing !== null,
      tempo: playing?.tempo ?? null,
      instruments: [],
      level: playing ? 0.1 : 0,
      blocked: false,
    }),
    score: () => playing,
    now: () => clock / 1000,
    nextStart: () => clock / 1000,
    playSection: ({ tempo, parts }) => {
      sections += 1;
      playing = { tempo, parts };
    },
    wake: () => {},
    dispose: () => {},
  };
}

beforeEach(() => {
  view = {
    presetId: 'gentle',
    live: false,
    picturePaused: false,
    reduceFlashing: false,
    visible: true,
    keepsPreset: false,
    hasSound: true,
  };
  clock = 1_000_000;
  paused = false;
  listening = 0;
  duringListen = () => {};
  played = [];
  playing = null;
  stillOurs = true;
  sections = 0;
  shown = [];
  wrote = [];
  const deps: PerformerDeps = {
    view: () => view,
    preset: (id) => CATALOG.find((preset) => preset.id === id) ?? null,
    showPreset: (id) => {
      shown.push(id);
      view = { ...view, presetId: id };
    },
    presetShown: async (id) => view.presetId === id,
    writeField: (field, value) => wrote.push([field, value]),
    readField: () => 1,
    setsItself: (field) => field === 'zoom',
    listenTo: async () => {
      listening += 1;
      duringListen();
      view = { ...view, live: true };
    },
    stillListening: () => stillOurs,
    createPlayer: fakePlayer,
    isPaused: () => paused,
    announce: () => {},
    now: () => clock,
  };
  performer = new StagePerformer(deps);
});

const refusal = (reply: StageReply) => (reply.ok ? null : reply.refusal);
const music = {
  action: 'music',
  tempo: 90,
  parts: [{ instrument: 'pad', pattern: 'c3' }],
};
const show = (presetId: string) =>
  performer.perform({ action: 'preset', presetId });

describe('a press of Pause or Disconnect', () => {
  test('also stops a command that is already under way', async () => {
    view = { ...view, live: true };
    await performer.begin();
    duringListen = () => performer.end();
    expect(refusal(await performer.perform(music))).toBe('paused');
    expect(played).toEqual([]);
  });

  test('stops one waiting for a preset', async () => {
    await performer.begin();
    const change = show('calm');
    paused = true;
    expect(refusal(await change)).toBe('paused');
  });
});

describe('presets', () => {
  test('only catalog presets measured calm go up, even with Reduce flashing off', async () => {
    expect(refusal(await show('strobe'))).toBe('flashing-preset');
    expect(refusal(await show('busy'))).toBe('flashing-preset');
    expect(refusal(await show('unmeasured'))).toBe('flashing-preset');
    expect(refusal(await show('mine'))).toBe('unknown-preset');
    expect(refusal(await show('nothing'))).toBe('unknown-preset');
    expect(shown).toEqual([]);
    expect((await show('calm')).ok).toBe(true);
    expect(shown).toEqual(['calm']);
  });

  test('search offers exactly what the screen accepts', () => {
    for (const preset of CATALOG.filter(({ bundledFile }) => bundledFile)) {
      expect(playsOnScreen(preset.sensoryProfile)).toBe(
        mayShowPreset(preset) === 'yes',
      );
    }
  });

  test('cannot be cut in quickly enough to strobe, scenes included', async () => {
    await performer.begin();
    await performer.perform({ action: 'scene', do: 'save', name: 'a' });
    await show('calm');
    expect(refusal(await show('gentle'))).toBe('too-fast');
    expect(
      refusal(
        await performer.perform({ action: 'scene', do: 'recall', name: 'a' }),
      ),
    ).toBe('too-fast');
    clock += LINK_LIMITS.presetGapMs;
    expect((await show('gentle')).ok).toBe(true);
  });

  test('a preset of the visitor’s own is not named to the AI', async () => {
    view = { ...view, presetId: 'mine' };
    const reply = await performer.perform({ action: 'check' });
    expect(reply.ok && reply.report.presetId).toBeNull();
    expect(JSON.stringify(reply)).not.toContain('mine');
  });
});

describe('the visitor stays in charge', () => {
  test('nothing sounds before they press the button', async () => {
    expect(refusal(await performer.perform(music))).toBe('not-ready');
    expect(played).toEqual([]);
    await performer.begin();
    expect((await performer.perform(music)).ok).toBe(true);
    expect(played).toHaveLength(1);
  });

  test('getting a code starts an idle stage and leaves a live one alone', async () => {
    view = { ...view, live: true };
    await performer.begin();
    expect(listening).toBe(0);
    await performer.perform(music);
    expect(listening).toBe(1);
  });

  test('paused, an AI can look and not touch', async () => {
    await performer.begin();
    paused = true;
    for (const command of [
      music,
      { action: 'preset', presetId: 'calm' },
      { action: 'glide', to: { warp: 2 } },
      { action: 'stop', what: 'everything' },
      { action: 'scene', do: 'save', name: 'a' },
      { action: 'say', text: 'Hello' },
      { action: 'show', show: { tempo: 90, sections: [{ bars: 4 }] } },
    ]) {
      expect(refusal(await performer.perform(command))).toBe('paused');
    }
    expect((await performer.perform({ action: 'check' })).ok).toBe(true);
    expect(played).toEqual([]);
    expect(shown).toEqual([]);
  });

  test('a title and a line each come down on their own time', async () => {
    jest.useFakeTimers();
    try {
      await performer.begin();
      const say = (style: string, seconds: number) =>
        performer.perform({ action: 'say', text: 'Hello', style, seconds });
      await say('title', 5);
      await say('line', 10);
      jest.advanceTimersByTime(5_001);
      expect(getStageWords().middle).toBeNull();
      expect(getStageWords().line).not.toBeNull();
      jest.advanceTimersByTime(5_000);
      expect(getStageWords().line).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test('disconnecting stops the music and forgets the scenes', async () => {
    await performer.begin();
    await performer.perform(music);
    await performer.perform({ action: 'scene', do: 'save', name: 'a' });
    performer.end();
    expect(playing).toBeNull();
    expect(performer.report().scenes).toBe(0);
  });
});

describe('a planned show', () => {
  const planned = (preset: string, parts: unknown = music.parts) => ({
    action: 'show',
    show: {
      tempo: 90,
      parts: (parts as object[] | null)?.map((part) => ({
        name: 'pad',
        ...part,
      })),
      sections: [
        { bars: 4, ...(parts ? { play: ['pad'] } : {}) },
        { bars: 4, preset },
      ],
    },
  });

  test('is refused before a note when any picture in it may flash', async () => {
    await performer.begin();
    expect(refusal(await performer.perform(planned('strobe')))).toBe(
      'flashing-preset',
    );
    expect(refusal(await performer.perform(planned('mine')))).toBe(
      'unknown-preset',
    );
    expect(sections).toBe(0);
  });

  test('ends when they pause, disconnect, or the AI takes over by hand', async () => {
    await performer.begin();
    const start = () => performer.perform(planned('calm'));
    const state = () => performer.report().show?.state;
    expect((await start()).ok).toBe(true);
    expect(sections).toBe(1);
    paused = true;
    performer.pauseChanged();
    expect(playing).toBeNull();
    expect(state()).toBe('held');
    paused = false;

    await start();
    await show('calm');
    expect(state()).toBe('stopped');
    await start();
    await performer.perform({ action: 'stop', what: 'everything' });
    expect(state()).toBe('stopped');
    await start();
    performer.end();
    expect(performer.report().show).toBeNull();
    expect(playing).toBeNull();
  });

  test('without music leaves their own playing', async () => {
    view = { ...view, live: true };
    await performer.begin();
    const reply = await performer.perform(planned('calm', null));
    expect(reply).toMatchObject({
      ok: true,
      report: { sound: 'theirs', show: { state: 'playing' } },
    });
    expect(listening).toBe(0);
    performer.end();
  });

  test('a preset they turn to themselves is theirs to keep', async () => {
    await performer.begin();
    await performer.perform(planned('calm'));
    performer.presetChanged('busy');
    expect(performer.report().show?.handsOff).toEqual(['picture']);
    performer.end();
  });

  test('nobody’s AI moves on from a preset they pressed "Keep" on', async () => {
    view = { ...view, keepsPreset: true };
    expect(refusal(await show('calm'))).toBe('kept-preset');
    expect(shown).toEqual([]);
  });
});

describe('what arrives is checked here too', () => {
  test('junk, code and settings are refused and write nothing', async () => {
    await performer.begin();
    for (const command of [
      null,
      { action: 'run', id: 'toggle-reduce-flashing' },
      { action: 'glide', to: { reduceFlashing: 0 } },
      { action: 'glide', to: { q1: 1 } },
      {
        action: 'music',
        tempo: 90,
        parts: [{ instrument: 'keys', pattern: 'fetch("//x")' }],
      },
    ]) {
      expect(refusal(await performer.perform(command))).toBe('bad-request');
    }
    expect(wrote).toEqual([]);
    expect(played).toEqual([]);
  });

  test('the rate is counted here as well as at the relay', async () => {
    for (let i = 0; i < LINK_LIMITS.commandsPerMinute; i += 1) {
      expect((await performer.perform({ action: 'check' })).ok).toBe(true);
    }
    expect(refusal(await performer.perform({ action: 'check' }))).toBe(
      'too-fast',
    );
    clock += 60_001;
    expect((await performer.perform({ action: 'check' })).ok).toBe(true);
  });

  test('says when the preset overrules a control', async () => {
    await performer.begin();
    const reply = await performer.perform({
      action: 'glide',
      to: { zoom: 1.1, warp: 2 },
    });
    expect(reply).toMatchObject({ ok: true, overridden: ['zoom'] });
  });

  test('keeps to a dozen scenes', async () => {
    const save = (name: string) =>
      performer.perform({ action: 'scene', do: 'save', name });
    for (let i = 0; i < LINK_LIMITS.scenes; i += 1) await save(`s${i}`);
    expect(refusal(await save('one more'))).toBe('too-many-scenes');
    expect((await save('s3')).ok).toBe(true);
    expect(
      refusal(
        await performer.perform({ action: 'scene', do: 'recall', name: 'no' }),
      ),
    ).toBe('unknown-scene');
  });
});

describe('when the visitor takes the sound back', () => {
  test('stopping the audio stops the music the AI started', async () => {
    await performer.begin();
    await performer.perform(music);
    expect(playing).not.toBeNull();
    await Bun.sleep(300);
    stillOurs = false;
    view = { ...view, live: false, hasSound: false };
    await Bun.sleep(300);
    expect(playing).toBeNull();
    performer.dispose();
  });

  test('so does picking another source, and the AI can start again', async () => {
    await performer.begin();
    await performer.perform(music);
    await Bun.sleep(300);
    stillOurs = false;
    await Bun.sleep(300);
    expect(playing).toBeNull();

    stillOurs = true;
    clock += 60_000;
    expect((await performer.perform(music)).ok).toBe(true);
    expect(playing).not.toBeNull();
    expect(listening).toBe(2);
    performer.dispose();
  });

  test('music that nobody touched plays on', async () => {
    await performer.begin();
    await performer.perform(music);
    await Bun.sleep(500);
    expect(playing).not.toBeNull();
    performer.dispose();
  });
});
