/**
 * Playing an experience configuration (#1790) on a running session: it
 * waits for its scene, refuses a different source revision with a reason,
 * writes declared controls only when the clock advances, and lets comfort
 * settings tighten but never loosen what it does.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type ActiveSceneSource,
  createExperienceConfigurationPlayer,
} from '../../src/js/frontend/engine/experience-configuration-player.ts';
import {
  createExperienceManifest,
  type ExperienceManifest,
  encodeExperienceManifest,
} from '../../src/js/milkdrop/experience-manifest.ts';
import type { ExperienceCeilings } from '../../src/js/milkdrop/experience-modulation.ts';
import { findReferenceExperience } from '../../src/js/milkdrop/reference-experiences.ts';

const SCENE_ID = 'stims-living-geometry';
const living = findReferenceExperience(SCENE_ID);
if (!living) throw new Error('missing Living Geometry');
const source = readFileSync(
  join(import.meta.dir, `../../public/milkdrop-presets/${SCENE_ID}.milk`),
  'utf8',
);

function manifest(
  overrides: Partial<Parameters<typeof createExperienceManifest>[0]> = {},
): ExperienceManifest {
  const result = createExperienceManifest({
    id: 'slow-coral',
    title: 'Slow coral',
    experience: living as NonNullable<typeof living>,
    source,
    driver: 'autonomous',
    seed: 7,
    parameters: { growth: 0.05 },
    modulators: [
      {
        target: 'perturbation',
        source: { kind: 'lfo', shape: 'sine', hz: 0.1, phase: 0 },
        depth: 0.2,
      },
      {
        target: 'luminance',
        source: { kind: 'lfo', shape: 'triangle', hz: 0.05, phase: 0.25 },
        depth: 0.2,
      },
    ],
    ...overrides,
  });
  if (!result.ok) throw new Error(result.errors.join('\n'));
  return result.manifest;
}

function setup(
  personal: ExperienceCeilings = {
    maxBrightness: null,
    reduceFlashing: false,
  },
) {
  let stage: ActiveSceneSource | null = null;
  const comfort = { ...personal };
  const writes: Record<string, number>[] = [];
  let frame: Record<string, number> = {};
  let statusChanges = 0;
  const player = createExperienceConfigurationPlayer({
    getActiveSource: () => stage,
    setField: (variable, value) => {
      frame[variable] = value;
    },
    getPersonalCeilings: () => comfort,
    onStatusChange: () => {
      statusChanges += 1;
    },
  });
  const advance = (time: number) => {
    frame = {};
    player.advance(time);
    if (Object.keys(frame).length > 0) writes.push(frame);
    return frame;
  };
  return {
    player,
    comfort,
    writes,
    advance,
    statusChanges: () => statusChanges,
    show(next: ActiveSceneSource | null) {
      stage = next;
      return player.sync();
    },
  };
}

describe('experience configuration player', () => {
  test('waits for its scene, then plays every declared control', () => {
    const view = setup();
    view.show({ id: 'some-other-preset', raw: null });
    expect(view.player.load(manifest()).state).toBe('pending');
    expect(view.advance(1)).toEqual({});

    expect(view.show({ id: SCENE_ID, raw: source })).toBe(true);
    expect(view.player.getStatus()).toMatchObject({
      state: 'active',
      title: 'Slow coral',
      sceneTitle: 'Living Geometry',
      unmetCeilings: [],
    });
    const values = view.advance(2);
    for (const control of living?.controls ?? []) {
      expect(values[control.variable]).toBeNumber();
    }
    expect(values.growth).toBe(0.05);
  });

  test('a different source revision is refused with a reason, and nothing is written', () => {
    const view = setup();
    view.player.load(manifest());
    expect(view.show({ id: SCENE_ID, raw: `${source}\n// edited` })).toBe(
      false,
    );
    const status = view.player.getStatus();
    expect(status?.state).toBe('error');
    expect(status?.state === 'error' && status.message).toContain(
      'different revision of Living Geometry',
    );
    expect(view.advance(1)).toEqual({});
    expect(view.player.getActive()).toBeNull();
  });

  test('a scene with no bundled source is refused as missing', () => {
    const view = setup();
    view.player.load(manifest());
    view.show({ id: SCENE_ID, raw: null });
    const status = view.player.getStatus();
    expect(status?.state === 'error' && status.message).toContain(
      "isn't available here",
    );
  });

  test('an unreadable link is refused with a reason', () => {
    const view = setup();
    const status = view.player.loadToken('x1~not-a-real-payload');
    expect(status.state).toBe('error');
    expect(status.state === 'error' && status.message.length).toBeGreaterThan(
      0,
    );
    expect(view.player.getActive()).toBeNull();
  });

  test('a link token restores the same configuration', () => {
    const view = setup();
    view.show({ id: SCENE_ID, raw: source });
    const original = manifest();
    view.player.loadToken(encodeExperienceManifest(original));
    expect(view.player.getActive()).toEqual(original);
  });

  test('moving to another preset ends the configuration', () => {
    const view = setup();
    view.show({ id: SCENE_ID, raw: source });
    view.player.load(manifest());
    expect(view.player.getStatus()?.state).toBe('active');
    view.show(null);
    expect(view.player.getStatus()).toBeNull();
    expect(view.advance(3)).toEqual({});
  });

  test('clear stops all modulation work', () => {
    const view = setup();
    view.show({ id: SCENE_ID, raw: source });
    view.player.load(manifest());
    view.player.clear();
    expect(view.player.getStatus()).toBeNull();
    expect(view.advance(3)).toEqual({});
  });

  test('reduce flashing on this device holds brightness steady whatever the link says', () => {
    const view = setup({ maxBrightness: null, reduceFlashing: true });
    view.show({ id: SCENE_ID, raw: source });
    // The configuration does not ask for reduced flashing; the viewer's
    // own setting still wins.
    view.player.load(manifest({ constraints: { reduceFlashing: false } }));
    const luminance = [0, 3, 7, 11].map((t) => view.advance(t).luminance);
    expect(new Set(luminance).size).toBe(1);
  });

  test('turning on reduce flashing mid-session takes effect at once', () => {
    const view = setup();
    view.show({ id: SCENE_ID, raw: source });
    view.player.load(manifest());
    const moving = [0, 3, 7].map((t) => view.advance(t).luminance);
    expect(new Set(moving).size).toBeGreaterThan(1);
    view.comfort.reduceFlashing = true;
    view.player.refreshCeilings();
    const steady = [0, 3, 7].map((t) => view.advance(t).luminance);
    expect(new Set(steady).size).toBe(1);
  });

  test('a ceiling the scene cannot reach is said plainly', () => {
    const view = setup({ maxBrightness: 0, reduceFlashing: false });
    view.show({ id: SCENE_ID, raw: source });
    view.player.load(manifest());
    const status = view.player.getStatus();
    expect(status?.state === 'active' && status.unmetCeilings).toEqual([
      expect.stringContaining("can't be dimmed below"),
    ]);
  });
});
