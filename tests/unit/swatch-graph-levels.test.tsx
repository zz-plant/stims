import { afterEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  setAudioBandScalars,
  setAudioEnergy,
} from '../../src/js/frontend/engine-audio-energy-store.ts';
import { SwatchGraph } from '../../src/js/frontend/Swatch.tsx';

/**
 * The store's bands are on MilkDrop's relative scale, where 1.0 is nominal
 * and silence also reads 1.0. The graph's columns top out at 1, so drawing
 * those values raw kept all three bars at full height (#2001).
 */
let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  setAudioEnergy(0);
  setAudioBandScalars(0, 0, 0);
});

function renderGraph() {
  (
    globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root?.render(createElement(SwatchGraph)));
  const graph = host.querySelector<HTMLElement>('.stims-swatch-graph');
  if (!graph) throw new Error('graph did not render');
  const level = (band: string) =>
    Number(graph.style.getPropertyValue(`--band-${band}`));
  return { level };
}

test('silence leaves the bars at rest, not at full height', () => {
  const { level } = renderGraph();

  act(() => {
    setAudioEnergy(0);
    setAudioBandScalars(1, 1, 1);
  });

  expect(level('bass')).toBe(0);
  expect(level('mid')).toBe(0);
  expect(level('treble')).toBe(0);
});

test('steady music sits below the top, and a bass hit rises above the rest', () => {
  const { level } = renderGraph();

  act(() => {
    setAudioEnergy(0.5);
    setAudioBandScalars(1, 1, 1);
  });
  const steady = level('bass');
  expect(steady).toBeGreaterThan(0);
  expect(steady).toBeLessThan(1);

  act(() => setAudioBandScalars(3, 1, 1));
  expect(level('bass')).toBeGreaterThan(level('mid'));
  expect(level('bass')).toBeLessThanOrEqual(1);
});
