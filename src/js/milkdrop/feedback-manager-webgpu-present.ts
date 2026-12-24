/**
 * The WebGPU present pass: the last step to the screen, with bloom and
 * aberration, and the dissolve from one preset to the next.
 *
 * Part of the WebGPU feedback pipeline (feedback-manager-webgpu-tsl.ts). It has
 * to agree pixel for pixel with the WebGL path, so compare the two with
 * `bun run lab:backend-diff` after editing it.
 *
 * The file-level `noExplicitAny` suppression is deliberate: TSL's node graphs
 * are not fully typed under the repo's current module resolution.
 */
// biome-ignore-all lint/suspicious/noExplicitAny: TSL node graphs are not fully typed under the repo's current moduleResolution.

import { DataTexture, type Texture, Vector2 } from 'three';
import { TSL } from 'three/webgpu';
import { MILKDROP_BLEND_DISSOLVE } from './feedback-composite-profile.ts';
import { sampleFeedbackTarget } from './feedback-manager-webgpu-composite.ts';
import type { TslNode } from './renderer-helpers/tsl-node-types.ts';

const {
  clamp,
  dot,
  Fn,
  floor,
  fract,
  If,
  max,
  mix,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} = TSL;

/**
 * What `savedTex` holds until the first snapshot: a texture no other node in
 * the present material can ever hold.
 *
 * three.js gives texture nodes that hold the same texture when a material
 * compiles ONE shared binding (UniformNode.getSharedNode hashes a texture
 * node by its texture's uuid), owned by whichever node registered first.
 * `savedTex` used to start on the display target `currentTex` samples, so the
 * two compiled into a single binding and every later `savedTex.value = …` was
 * ignored: the WebGPU crossfade dissolved the live frame into itself and the
 * outgoing preset never appeared at all.
 */
export const PRESENT_SAVED_PLACEHOLDER = (() => {
  const placeholder = new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  placeholder.needsUpdate = true;
  return placeholder;
})();

export function createPresentUniforms(initialSource: Texture) {
  return {
    currentTex: texture(initialSource),
    savedTex: texture(PRESENT_SAVED_PLACEHOLDER),
    transitionAlpha: uniform(0),
    patternAspect: uniform(16 / 9),
    // 1 zooms a still snapshot as it dissolves; 0 for another deck's live
    // frame, which moves on its own (setTransitionSource).
    savedDrift: uniform(1),
    // Display-frame postprocessing (profile-driven). Applied here — over the
    // COMPOSITED frame the present pass samples — never inside the composite
    // pass, which cannot take neighbor samples of its own output.
    postBloomStrength: uniform(0),
    postBloomRadius: uniform(0.5),
    postBloomThreshold: uniform(0.85),
    postChromaticAberration: uniform(0),
    postTexelSize: uniform(new Vector2(1 / 1280, 1 / 720)),
  };
}

export function createPresentOutputNode(
  uniforms: ReturnType<typeof createPresentUniforms>,
) {
  // MilkDrop-style dissolve, mirroring the WebGL present shader in
  // feedback-manager-shared.ts: a static noise pattern sets when each pixel
  // flips from the saved frame to the live preset, so the transition sweeps
  // through the image in organic patches instead of one flat fade. Knobs
  // live in MILKDROP_BLEND_DISSOLVE (feedback-composite-profile.ts).
  // Sin-free hash (Dave Hoskins): fract(sin(x) * 43758.5453) breaks down on
  // mediump mobile GPUs (Mali/Adreno) and costs more there.
  const hash21 = (p: any) => {
    const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031));
    const q = p3.add(dot(p3, p3.yzx.add(33.33)));
    return fract(q.x.add(q.y).mul(q.z));
  };
  // p is a 2D sample point: `u` below swizzles .x/.y, which only exists if
  // the parameter says it is a vec2 rather than `any`.
  const valueNoise = (p: TslNode<'vec2'>) => {
    const i = floor(p);
    const f = fract(p);
    const u = f.mul(f).mul(f.mul(-2.0).add(3.0));
    const a = hash21(i);
    const b = hash21(i.add(vec2(1.0, 0.0)));
    const c = hash21(i.add(vec2(0.0, 1.0)));
    const d = hash21(i.add(vec2(1.0, 1.0)));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  };
  const {
    coarseScale,
    fineScale,
    coarseWeight,
    fineOffset,
    band,
    savedZoomDrift,
  } = MILKDROP_BLEND_DISSOLVE;
  return Fn(() => {
    // Screen space for the effect math below, render-target space for the
    // reads themselves.
    const presentUv = uv();
    const current = sampleFeedbackTarget(uniforms.currentTex, presentUv);
    const base = current.rgb.toVar();

    // Chromatic aberration over the composited frame (profile-driven).
    If(step(0.0001, uniforms.postChromaticAberration), () => {
      const offset = presentUv
        .sub(0.5)
        .mul(uniforms.postChromaticAberration)
        .mul(uniforms.postTexelSize);
      const red = sampleFeedbackTarget(
        uniforms.currentTex,
        clamp(presentUv.add(offset), vec2(0), vec2(1)),
      ).r;
      const blue = sampleFeedbackTarget(
        uniforms.currentTex,
        clamp(presentUv.sub(offset), vec2(0), vec2(1)),
      ).b;
      base.assign(vec3(red, base.g, blue));
    });

    // Bloom over the composited frame (profile-driven).
    If(step(0.0001, uniforms.postBloomStrength), () => {
      const texel = uniforms.postTexelSize.mul(
        max(uniforms.postBloomRadius, 0.0001),
      );
      const top = sampleFeedbackTarget(
        uniforms.currentTex,
        clamp(presentUv.add(vec2(0, texel.y), vec2(0), vec2(1))),
      ).rgb;
      const bottom = sampleFeedbackTarget(
        uniforms.currentTex,
        clamp(presentUv.sub(vec2(0, texel.y), vec2(0), vec2(1))),
      ).rgb;
      const left = sampleFeedbackTarget(
        uniforms.currentTex,
        clamp(presentUv.sub(vec2(texel.x, 0), vec2(0), vec2(1))),
      ).rgb;
      const right = sampleFeedbackTarget(
        uniforms.currentTex,
        clamp(presentUv.add(vec2(texel.x, 0), vec2(0), vec2(1))),
      ).rgb;
      const blurred = top.add(bottom).add(left).add(right).div(4);
      const lum = dot(blurred, vec3(0.299, 0.587, 0.114));
      // UnrealBloom-style luminosity high-pass: add only the ABOVE-THRESHOLD
      // portion of the blurred neighborhood. Adding the full blurred color
      // under a threshold mask washed uniformly bright frames (noisevol comp
      // marble) toward white — ~40% clipped pixels vs ~1% on WebGL.
      const excess = max(lum.sub(uniforms.postBloomThreshold), 0).div(
        max(lum, 0.0001),
      );
      base.assign(
        base.add(blurred.mul(excess).mul(uniforms.postBloomStrength)),
      );
    });

    const live = max(base, vec3(0));
    const result = vec4(live, current.a).toVar();
    const linearA = clamp(uniforms.transitionAlpha, 0, 1);
    // Uniform branch mirroring the WebGL shader's early-out: the present
    // pass runs full-screen every frame, so outside a preset transition the
    // GPU must skip the dissolve math entirely (transitionAlpha is a
    // uniform, so this is uniform control flow and genuinely branches).
    If(linearA.greaterThan(0.001), () => {
      // Ease the global progression so the wipe starts and ends gently
      // instead of snapping into motion off the linear alpha ramp.
      const a = smoothstep(0.0, 1.0, linearA);
      // A saved snapshot is still; zoom it slowly as it dissolves out
      // (alpha runs 1 -> 0) so the outgoing image keeps moving instead of
      // freezing for the whole blend. Off for a live deck's frame
      // (savedDrift 0), which moves on its own.
      const drift = a
        .oneMinus()
        .mul(savedZoomDrift)
        .mul(uniforms.savedDrift)
        .add(1.0);
      const savedUv = uv().sub(0.5).div(drift).add(0.5);
      const saved = sampleFeedbackTarget(uniforms.savedTex, savedUv);
      // Aspect-corrected sample point keeps dissolve patches round on any
      // viewport instead of stretched across the wide axis.
      const p = vec2(uv().x.mul(uniforms.patternAspect), uv().y);
      const pattern = valueNoise(p.mul(coarseScale))
        .mul(coarseWeight)
        .add(
          valueNoise(p.mul(fineScale).add(fineOffset)).mul(1 - coarseWeight),
        );
      // Remap so a=1 keeps every pixel on the saved frame and a=0 releases
      // every pixel, regardless of where its pattern threshold landed.
      const aa = a.mul(1.0 + 2.0 * band).sub(band);
      const local = smoothstep(pattern.sub(band), pattern.add(band), aa);
      // The live side keeps its bloom and aberration (`live`, not the raw
      // sample): the snapshot was taken through this pass with them on, so
      // dropping them here made them blink off for the length of the blend.
      // Not `result.rgb` — a swizzle of a WGSL var that is assigned in this
      // branch fails Tint's IR lowering on Metal ("swizzle view instruction
      // still has usages"), and the whole present pipeline goes invalid.
      const currentSq = live.mul(live);
      const savedSq = saved.rgb.mul(saved.rgb);
      const blendedRgb = mix(currentSq, savedSq, local).sqrt();
      const blendedAlpha = mix(current.a, saved.a, local);
      result.assign(vec4(blendedRgb, blendedAlpha));
    });
    return result;
  })();
}
