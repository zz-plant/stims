/**
 * The semantic brush (`brushEel` in canvas-gesture-handler.ts) writes a
 * per-pixel equation scoped to one screen quadrant. Spec #1683 asks that it
 * produce "valid, compiling quadrant-scoped EEL". These tests compile every
 * string it can produce with the real toolchain, run it in the VM, and check
 * the warp it builds moves only its own quadrant.
 *
 * The first version used `if(cond, zoom = …)`. That compiled cleanly, but
 * the stage builds its per-pixel warp mesh only for top-level writes, so the
 * brush did nothing on screen. The "moves the picture" checks below fail on
 * that form.
 */
import { describe, expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import {
  type BrushCoupling,
  brushEel,
} from '../../src/js/frontend/canvas-gesture-handler.ts';
import type { MilkdropRuntimeSignals } from '../../src/js/milkdrop/types.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';

const QUADRANTS = ['tl', 'tr', 'bl', 'br'] as const;
const COUPLINGS: BrushCoupling[] = ['bass', 'ripple', 'freeze'];

// Motion everywhere, so a quadrant held still (freeze) differs from the rest,
// and a ripple has a warp to add to.
const BASE = [
  'fDecay=0.980000',
  'fWarpScale=1.000000',
  'fWarpAnimSpeed=1.000000',
  'per_frame_1=zoom = 1.05; rot = 0.1; dx = 0.01; warp = 0.5;',
];
// A per-pixel line that writes the warp targets without changing them, so
// the baseline gets the same per-pixel warp mesh the brushed preset does.
const IDENTITY = 'zoom = zoom; rot = rot; warp = warp; dx = dx; dy = dy;';

let serial = 0;
function compile(perPixel: string) {
  return compileMilkdropPresetSource(
    `[preset00]\n${[...BASE, `per_pixel_1=${perPixel}`].join('\n')}\n`,
    { id: `brush-eel-${serial++}` },
  );
}

function signals(): MilkdropRuntimeSignals {
  return {
    time: 1,
    deltaMs: 16.67,
    frame: 0,
    fps: 60,
    // Square, so per-pixel x and y both span exactly [0, 1].
    aspect: 1,
    bass: 0.7,
    mid: 0.5,
    mids: 0.5,
    treb: 0.4,
    treble: 0.4,
    bassAtt: 0.6,
    midAtt: 0.45,
    midsAtt: 0.45,
    treb_att: 0.35,
    trebleAtt: 0.35,
    treble_att: 0.35,
    bass_att: 0.6,
    mid_att: 0.45,
    mids_att: 0.45,
    rms: 0.5,
    vol: 0.5,
    music: 0.58,
    beat: 0,
    beatPulse: 0.2,
    beat_pulse: 0.2,
    transient: 0,
    spectralFlux: 0,
    bandFlux: 0,
    frequencyData: new Uint8Array(64).fill(160),
    waveformData: new Float32Array(512),
  } as unknown as MilkdropRuntimeSignals;
}

function warpOf(perPixel: string) {
  const compiled = compile(perPixel);
  const errors = compiled.diagnostics.filter((d) => d.severity === 'error');
  expect(errors).toEqual([]);
  const frame = createMilkdropVM(compiled).step(signals());
  if (!frame.warpField) {
    throw new Error(`no per-pixel warp mesh for: ${perPixel}`);
  }
  return frame.warpField;
}

/** Warp-field uvs are texture space, v up; MilkDrop's y runs top-down. */
function inQuadrant(q: (typeof QUADRANTS)[number], u: number, v: number) {
  const left = u < 0.5;
  const top = v > 0.5;
  switch (q) {
    case 'tl':
      return left && top;
    case 'tr':
      return !left && top;
    case 'bl':
      return left && !top;
    case 'br':
      return !left && !top;
  }
}

describe('brushEel', () => {
  const baseline = warpOf(IDENTITY);

  for (const quadrant of QUADRANTS) {
    for (const coupling of COUPLINGS) {
      test(`${quadrant} ${coupling} compiles and moves only its quadrant`, () => {
        const warp = warpOf(brushEel(quadrant, coupling));
        let moved = 0;
        const outside: string[] = [];
        for (let i = 0; i < warp.uvs.length / 2; i += 1) {
          const u = warp.uvs[2 * i];
          const v = warp.uvs[2 * i + 1];
          const su = warp.sampleUvs[2 * i];
          const sv = warp.sampleUvs[2 * i + 1];
          expect(Number.isFinite(su) && Number.isFinite(sv)).toBe(true);
          const delta =
            Math.abs(su - baseline.sampleUvs[2 * i]) +
            Math.abs(sv - baseline.sampleUvs[2 * i + 1]);
          if (delta < 1e-6) continue;
          moved += 1;
          if (!inQuadrant(quadrant, u, v)) {
            outside.push(`(${u.toFixed(2)}, ${v.toFixed(2)})`);
          }
        }
        expect(outside).toEqual([]);
        expect(moved).toBeGreaterThan(0);
      });
    }
  }

  test('freeze holds its quadrant at the identity sample', () => {
    const warp = warpOf(brushEel('tl', 'freeze'));
    for (let i = 0; i < warp.uvs.length / 2; i += 1) {
      const u = warp.uvs[2 * i];
      const v = warp.uvs[2 * i + 1];
      if (!inQuadrant('tl', u, v)) continue;
      expect(warp.sampleUvs[2 * i]).toBeCloseTo(u, 5);
      expect(warp.sampleUvs[2 * i + 1]).toBeCloseTo(v, 5);
    }
  });
});
