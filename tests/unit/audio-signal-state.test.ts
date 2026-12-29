import { afterEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  type AudioSignalState,
  classifyAudioSignal,
  describeAudioSignal,
  isInheritedLevel,
  nextSignalMark,
  SILENCE_GRACE_MS,
  useAudioSignalState,
} from '../../src/js/frontend/audio-signal-state.ts';
import { setAudioEnergy } from '../../src/js/frontend/engine-audio-energy-store.ts';

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  setAudioEnergy(0);
});

test('no source reads as off, whatever the meter last said', () => {
  expect(
    classifyAudioSignal({
      hasSource: false,
      awaitingGesture: false,
      msSinceSignal: 0,
    }),
  ).toBe('off');
});

test('the autoplay gate outranks silence, because it has a different fix', () => {
  // Both states look identical at the analyser — zero energy — but only one
  // is fixed by tapping the page, so the gate has to win.
  expect(
    classifyAudioSignal({
      hasSource: true,
      awaitingGesture: true,
      msSinceSignal: null,
    }),
  ).toBe('awaiting-gesture');
});

test('a source that has never produced signal is silent immediately', () => {
  expect(
    classifyAudioSignal({
      hasSource: true,
      awaitingGesture: false,
      msSinceSignal: null,
    }),
  ).toBe('silent');
});

test('a quiet passage inside the grace window still reads as live', () => {
  expect(
    classifyAudioSignal({
      hasSource: true,
      awaitingGesture: false,
      msSinceSignal: SILENCE_GRACE_MS - 1,
    }),
  ).toBe('live');
});

test('silence past the grace window is reported', () => {
  expect(
    classifyAudioSignal({
      hasSource: true,
      awaitingGesture: false,
      msSinceSignal: SILENCE_GRACE_MS,
    }),
  ).toBe('silent');
});

test('every state names the source it is describing', () => {
  // The detail line is the control's accessible name, so a state that
  // dropped the source name would leave a screen-reader user with "connected
  // but nothing is coming through" and no way to tell which source.
  for (const state of ['awaiting-gesture', 'silent', 'live'] as const) {
    expect(describeAudioSignal(state, 'Microphone').detail).toContain(
      'Microphone',
    );
  }
});

test('the off state does not invent a source it has no name for', () => {
  const { detail } = describeAudioSignal('off', null);
  expect(detail).not.toContain('undefined');
  expect(detail).not.toContain('null');
});

test('a steady non-zero level keeps refreshing the mark', () => {
  // The regression this exists for: the energy store notifies on change only,
  // so a level pinned at half scale delivers no events. A mark that advanced
  // only on notification went stale and the control said "No signal" over a
  // meter sitting at 0.587 — confidently wrong in exactly the situation it
  // was added to explain.
  let mark = nextSignalMark(0.587, null, 1_000);
  expect(mark).toBe(1_000);

  mark = nextSignalMark(0.587, mark, 1_000 + SILENCE_GRACE_MS * 2);
  expect(mark).toBe(1_000 + SILENCE_GRACE_MS * 2);

  expect(
    classifyAudioSignal({
      hasSource: true,
      awaitingGesture: false,
      msSinceSignal: 0,
    }),
  ).toBe('live');
});

test('a level under the floor leaves the previous mark to age out', () => {
  expect(nextSignalMark(0, 500, 9_000)).toBe(500);
  expect(nextSignalMark(0, null, 9_000)).toBeNull();
});

test('a level inherited from the previous source is not believed', () => {
  // The energy store is not cleared on a source change, so the first sample
  // after switching still reads the old source's level. Believing it reports
  // a microphone that has produced nothing as live, which is exactly what
  // resetting the mark is supposed to prevent.
  expect(isInheritedLevel(0.6, 0.6)).toBe(true);
  // Once the new source publishes anything of its own, the hold is released.
  expect(isInheritedLevel(0.61, 0.6)).toBe(false);
  expect(isInheritedLevel(0, 0.6)).toBe(false);
  // Nothing inherited (a first source in a fresh session) is never withheld.
  expect(isInheritedLevel(0.6, null)).toBe(false);
});

test('switching from one running source to another restarts the judgement', () => {
  const seen: AudioSignalState[] = [];
  function Probe({ source }: { source: string }) {
    seen.push(useAudioSignalState(true, source));
    return null;
  }
  (
    globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);

  act(() => root?.render(createElement(Probe, { source: 'demo' })));
  act(() => setAudioEnergy(0.5));
  expect(seen.at(-1)).toBe('live');

  // The demo's last level is still in the store when the microphone starts.
  // Both are running, so a hook that only watched "is anything running"
  // carried the demo's verdict over to a microphone that has sent nothing.
  act(() => root?.render(createElement(Probe, { source: 'microphone' })));
  expect(seen.at(-1)).toBe('silent');
});
