/**
 * The node graphs of the two composite passes: this frame's internal image, which
 * feeds the next frame, and the picture shown.
 *
 * Part of the WebGPU feedback pipeline (feedback-manager-webgpu-tsl.ts). It has
 * to agree pixel for pixel with the WebGL path, so compare the two with
 * `bun run lab:backend-diff` after editing it.
 *
 * The file-level `noExplicitAny` suppression is deliberate: TSL's node graphs
 * are not fully typed under the repo's current module resolution.
 */
// biome-ignore-all lint/suspicious/noExplicitAny: TSL node graphs are not fully typed under the repo's current moduleResolution.

import { TSL } from 'three/webgpu';
import {
  type CompositeUniformBag,
  createApplyFeedbackWarpNode,
  createSampleUvNode,
  sampleFeedbackTarget,
} from './feedback-manager-webgpu-composite.ts';
import {
  createCompositeAuxSampler,
  getShaderEnvValue,
  type ShaderNodeEnv,
  setShaderEnvValue,
} from './feedback-manager-webgpu-shader-env.ts';
import {
  applyDirectCompProgram,
  applyDirectWarpProgram,
  runPerPixelProgram,
  setPerPixelEnvGeometry,
} from './feedback-manager-webgpu-shader-programs.ts';
import {
  type ShaderNodeValue,
  shaderFloat,
} from './feedback-manager-webgpu-shader-values.ts';
import type { TslNode } from './renderer-helpers/tsl-node-types.ts';
import type {
  MilkdropFeedbackCompositeState,
  MilkdropShaderProgramPayload,
} from './types';
import {
  perPixelWritesTarget,
  perPixelWritesWarpTransform,
} from './warp-sample-transform.ts';

const {
  abs,
  clamp,
  cos,
  dot,
  Fn,
  floor,
  float,
  fract,
  If,
  mat3,
  max,
  min,
  mix,
  pow,
  select,
  sin,
  smoothstep,
  step,
  uv,
  vec2,
  vec3,
  vec4,
} = TSL;

/**
 * `colorValue` is declared as a vec3 rather than `any` so the mat3 multiply
 * below resolves to the vec3 overload. Left as `any`, three infers
 * `mat3.mul(any)` as returning another mat3, and the surrounding `clamp`
 * against vec3 bounds then has no matching overload.
 */
function hueRotateNode(colorValue: TslNode<'vec3'>, angle: TslNode<'float'>) {
  return Fn(() => {
    const s = sin(angle);
    const c = cos(angle);
    const rotationMatrix = mat3(
      float(0.213).add(c.mul(0.787)).sub(s.mul(0.213)),
      float(0.715).sub(c.mul(0.715)).sub(s.mul(0.715)),
      float(0.072).sub(c.mul(0.072)).add(s.mul(0.928)),
      float(0.213).sub(c.mul(0.213)).add(s.mul(0.143)),
      float(0.715).add(c.mul(0.285)).add(s.mul(0.14)),
      float(0.072).sub(c.mul(0.072)).sub(s.mul(0.283)),
      float(0.213).sub(c.mul(0.213)).sub(s.mul(0.787)),
      float(0.715).sub(c.mul(0.715)).add(s.mul(0.715)),
      float(0.072).add(c.mul(0.928)).add(s.mul(0.072)),
    );
    return clamp(rotationMatrix.mul(colorValue), vec3(0), vec3(1));
  })();
}

function applySaturationNode(colorValue: any, amount: any) {
  return Fn(() => {
    const luminance = dot(colorValue, vec3(0.299, 0.587, 0.114));
    return mix(vec3(luminance), colorValue, amount);
  })();
}

function applyContrastNode(colorValue: any, amount: any) {
  return clamp(colorValue.sub(0.5).mul(amount).add(0.5), vec3(0), vec3(1));
}

/**
 * Builds this frame's internal image — the warped previous frame with fresh
 * geometry blended on top — which is what feeds the next frame's warp.
 * MilkDrop never feeds the comp stage's output back into the loop, so the
 * comp program, color adjustments, and post chain all live in the
 * display-only composite node instead.
 */
/** nVideoEchoOrientation bit 0 flips x, bit 1 flips y. */
const applyVideoEchoOrientationNode = Fn(
  ([sampleUv, orientation]: [any, any]) => {
    const flipX = step(0.5, orientation.sub(floor(orientation.div(2)).mul(2)));
    const flipY = step(1.5, orientation.sub(floor(orientation.div(4)).mul(4)));
    return vec2(
      mix(sampleUv.x, float(1).sub(sampleUv.x), flipX),
      mix(sampleUv.y, float(1).sub(sampleUv.y), flipY),
    );
  },
);

export function createFeedbackBlendOutputNode(
  uniforms: CompositeUniformBag,
  shaderPrograms: {
    warp: MilkdropShaderProgramPayload | null;
    comp: MilkdropShaderProgramPayload | null;
  } = {
    warp: null,
    comp: null,
  },
  perPixelPrograms?: MilkdropFeedbackCompositeState['perPixelPrograms'],
) {
  const sampleUvNode = createSampleUvNode();
  const applyFeedbackWarpNode = createApplyFeedbackWarpNode();
  const sampleAuxTextureNode = createCompositeAuxSampler(uniforms);

  return Fn(() => {
    const hasDirectWarpProgram = shaderPrograms.warp !== null;
    const shaderEnv: ShaderNodeEnv = {
      values: new Map<string, ShaderNodeValue>(),
      uniforms,
      sampleUvNode,
      sampleAuxTextureNode,
    };
    const baseUv = uv();
    const centeredUv = baseUv.sub(0.5);

    const perPixelEnv: ShaderNodeEnv = {
      ...shaderEnv,
      values: new Map(shaderEnv.values),
    };
    // Blast-radius gate. Only a preset whose per-pixel block actually assigns
    // to cx/cy/sx/sy/zoomexp gets the full MilkDrop transform below; every
    // other preset keeps the byte-identical legacy node graph and therefore
    // cannot move by even one ULP. That covers presets with no per-pixel block
    // at all (100-square) and presets whose block only touches the four
    // variables the legacy path already consumed (rovastar-parallel-universe:
    // dx/dy only).
    const usesWarpTransformVariables = perPixelWritesWarpTransform(
      perPixelPrograms?.statements,
    );
    const perPixelRad = setPerPixelEnvGeometry(
      perPixelEnv,
      baseUv,
      usesWarpTransformVariables,
    );
    // offsetX is the frame's SAMPLING offset, which for a preset's own dx is
    // -dx (feedback-composite.ts; milkdropTranslationToSampleOffset is the
    // scalar twin). Per-pixel code reads and writes dx in MilkDrop's terms,
    // so it is handed dx back and what it writes is negated the same way. A
    // block that never writes dx keeps the uniform exactly. dy needs neither:
    // MilkDrop's v runs down, so its dy already is the y-up sampling offset.
    const writesDx = perPixelWritesTarget(perPixelPrograms?.statements, 'dx');
    if (perPixelPrograms) {
      setShaderEnvValue(
        perPixelEnv,
        'dx',
        shaderFloat(uniforms.offsetX.mul(-1)),
      );
      runPerPixelProgram(perPixelPrograms.statements, perPixelEnv);
    }
    const activeWarp =
      getShaderEnvValue(perPixelEnv, 'warp')?.node ?? uniforms.warpScale;
    const activeZoom =
      getShaderEnvValue(perPixelEnv, 'zoom')?.node ?? uniforms.zoomMul;
    const activeRot =
      getShaderEnvValue(perPixelEnv, 'rot')?.node ?? uniforms.rotation;
    const perPixelDx = writesDx
      ? getShaderEnvValue(perPixelEnv, 'dx')?.node
      : null;
    const activeOffsetX = perPixelDx ? perPixelDx.mul(-1) : uniforms.offsetX;
    const activeOffsetY =
      getShaderEnvValue(perPixelEnv, 'dy')?.node ?? uniforms.offsetY;

    // Sampling coordinates must invert the intended image transform (rotate
    // backward to find where displayed content came from), so negate the
    // rotation to make the image visually rotate by +rot, matching the WebGL
    // warp/composite shaders and the CPU/GPU mesh transform direction.
    const rotationSin = sin(activeRot).mul(-1);
    const rotationCos = cos(activeRot);
    const rotateAboutOrigin = (point: any) =>
      vec2(
        point.x.mul(rotationCos).sub(point.y.mul(rotationSin)),
        point.x.mul(rotationSin).add(point.y.mul(rotationCos)),
      );

    // Divisor floors keep the zoom's sign (floorWarpZoomDivisor in
    // warp-sample-transform.ts is the scalar twin): `zoom = -1` with zoomexp
    // 1 is MilkDrop's point mirror, and `max(zoom, 0.0001)` turned it into a
    // 10000x magnification of the centre pixel.
    const floorSignedDivisor = (divisor: any) =>
      select(
        divisor.lessThan(0),
        min(divisor, float(-0.0001)),
        max(divisor, float(0.0001)),
      );
    // MilkDrop samples the previous frame at uv / zoom^(zoomexp^(2rad-1)),
    // and zoomexp only raises zoom to a positive power, so a zoom of exactly
    // 0 makes every coordinate infinite or NaN and nothing of the previous
    // frame survives — projectM renders it black. The floor above would
    // instead read the frame magnified 10000x, a scrambled tiling once
    // wrapped, and 100-square's red border flooded the screen.
    const previousFrameKept = select(activeZoom.equal(0), float(0), float(1));

    let transformedUv: any;
    if (!usesWarpTransformVariables) {
      transformedUv = rotateAboutOrigin(centeredUv)
        .div(floorSignedDivisor(activeZoom))
        .add(vec2(activeOffsetX, activeOffsetY));
    } else {
      // The MilkDrop sampling transform, ordered as butterchurn 2.6.7's
      // runPixelEquations:2626-2657. Documented in full, with the points where
      // the repo's CPU mesh path disagrees, in warp-sample-transform.ts --
      // computeWarpSampleUv there is the scalar twin of this node graph and is
      // what the unit test pins. Keep the two in step.
      const activeCx =
        getShaderEnvValue(perPixelEnv, 'cx')?.node ??
        uniforms.warpCenterScale.x;
      const activeCy =
        getShaderEnvValue(perPixelEnv, 'cy')?.node ??
        uniforms.warpCenterScale.y;
      const activeSx =
        getShaderEnvValue(perPixelEnv, 'sx')?.node ??
        uniforms.warpCenterScale.z;
      const activeSy =
        getShaderEnvValue(perPixelEnv, 'sy')?.node ??
        uniforms.warpCenterScale.w;
      const activeZoomExp =
        getShaderEnvValue(perPixelEnv, 'zoomexp')?.node ??
        uniforms.warpZoomExponent;

      // cx/cy are MilkDrop [0,1] coordinates: aspect-squeezed, y measured
      // DOWNWARD. Screen uv here is aspect-free and y-up, so undo both --
      // exactly the inverse of the `x`/`y` the program was handed.
      const warpCentre = vec2(
        activeCx.sub(0.5).div(uniforms.aspect.x),
        activeCy.sub(0.5).div(uniforms.aspect.y).mul(-1),
      );

      // zoom ^ (zoomexp ^ (rad*2 - 1)), about the SCREEN centre -- never cx/cy.
      // The zoomexp == 1 branch returns `zoom` untouched because a GPU pow() is
      // exp2(y*log2(x)) and pow(z, 1.0) is therefore not z bit-for-bit; without
      // the select, every preset in the gate would shift by ~1e-7 for nothing.
      // The clamps bound the pow away from f32 overflow on presets that ship
      // extreme zoom/zoomexp pairs; they sit on the zoomexp != 1 branch only.
      // A zoom of exactly 0 is dropped by previousFrameKept above, whichever
      // branch it takes.
      const zoomPowExponent = clamp(
        pow(clamp(activeZoomExp, 0.0001, 10000), perPixelRad.mul(2).sub(1)),
        0.0001,
        10000,
      );
      const zoomMagnitude = clamp(
        pow(clamp(abs(activeZoom), 0.0001, 10000), zoomPowExponent),
        0.0001,
        10000,
      );
      const zoomDivisor = select(
        abs(activeZoomExp.sub(1)).lessThan(0.000001),
        activeZoom,
        select(activeZoom.lessThan(0), zoomMagnitude.mul(-1), zoomMagnitude),
      );
      const zoomedUv = centeredUv.div(floorSignedDivisor(zoomDivisor));

      // (u - c)/s + c, emitted as u/s + (c - c/s). At s == 1 the bracket is
      // `c - c` -- exactly zero -- and u/1 is exactly u, so a preset that moves
      // only cx/cy cannot perturb the coordinate here. Writing it the obvious
      // way instead loses ~1 ULP of the CENTRE, which is ~6e-8 of uv.
      // sx/sy of exactly zero would make that bracket Inf - Inf; the CPU path
      // guards the same case with `scaleX || 1`.
      const safeScale = vec2(
        select(abs(activeSx).lessThan(1e-8), float(1), activeSx),
        select(abs(activeSy).lessThan(1e-8), float(1), activeSy),
      );
      const scaledUv = zoomedUv
        .div(safeScale)
        .add(warpCentre.sub(warpCentre.div(safeScale)));

      // R(u - c) + c, emitted as R(u) + (c - R(c)) for the same reason: at
      // rot == 0 the rotation is the numeric identity, so the bracket is
      // exactly zero. This is what keeps 300-beatdetect-bassmidtreb --
      // `per_pixel_1=cx=x` over sx=sy=1, rot unset, zoom=1 -- bit-for-bit
      // identical to the legacy path. Its cx write is mathematically inert in
      // MilkDrop too, and a currently-passing reference must not move for it.
      transformedUv = rotateAboutOrigin(scaledUv)
        .add(warpCentre.sub(rotateAboutOrigin(warpCentre)))
        .add(vec2(activeOffsetX, activeOffsetY));
    }

    // MilkDrop warps only the previous frame; this frame's waves, shapes and
    // borders land on top where they were drawn. Sampling the scene at the
    // warped coordinate zoomed, rotated and rippled every fresh shape by the
    // preset's own transform before it reached the screen.
    // geometryAmount is 0 in the pass that wants the warp on its own.
    const current = uniforms.currentTex
      .sample(sampleUvNode(baseUv, uniforms.textureWrap))
      .mul(uniforms.geometryAmount);

    // Direct warp: mirror the WebGL warp pass. MilkDrop runs the warp shader
    // as its own pass over the previous frame (sampler_main = feedback) and
    // the shader's `ret` is the warped color.
    if (hasDirectWarpProgram) {
      const samplePreviousFrame = (sampleCoord: any) =>
        uniforms.previousTex.sample(
          sampleUvNode(sampleCoord, uniforms.textureWrap),
        ).rgb;
      const warpColor = applyDirectWarpProgram(
        shaderPrograms.warp,
        shaderEnv,
        transformedUv.add(0.5),
        samplePreviousFrame,
      );
      // The warp program's `ret` is already this frame's carried colour: a
      // preset warp shader owns its fade, so fDecay applies only when the
      // program did not lower and the previous frame is carried as-is. The
      // scene goes over it by coverage, as on the control-driven path below
      // (see the WebGL blend in feedback-shader-library.ts for both).
      const previousColor = (
        warpColor ??
        uniforms.previousTex
          .sample(sampleUvNode(baseUv, uniforms.textureWrap))
          .rgb.mul(uniforms.decay)
      ).mul(previousFrameKept);
      const coverage = clamp(current.a, 0, 1);
      const color = previousColor.mul(float(1).sub(coverage)).add(current.rgb);
      // Clamped like MilkDrop's 8-bit internal buffer; see the WebGL blend in
      // feedback-shader-library.ts for why half-float needs it.
      return vec4(clamp(color, vec3(0), vec3(1)), 1);
    }

    const currentUv = applyFeedbackWarpNode(
      transformedUv.add(0.5),
      activeWarp,
      activeRot,
    ).toVar();
    const previousUv = applyFeedbackWarpNode(
      currentUv.sub(0.5).div(floorSignedDivisor(uniforms.zoom)).add(0.5),
      activeWarp.mul(0.8),
      activeRot.mul(0.6),
    ).toVar();
    const warpTextureMask = step(0.5, uniforms.warpTextureSource).mul(
      step(0.0001, uniforms.warpTextureAmount),
    );
    // `CompositeUniformBag` is `Record<string, any>`, so `.mul(any)` resolves
    // to the widest overload (vec3) and the uv chain stops being a vec2.
    // These two are `uniform(new Vector2(...))` at their declaration
    // (feedback-manager-webgpu-composite.ts), so saying so here keeps the
    // chain honest without typing all 114 uniforms.
    const warpUv = currentUv
      .mul(uniforms.warpTextureScale as TslNode<'vec2'>)
      .add(uniforms.warpTextureOffset as TslNode<'vec2'>);
    const warpVector = sampleAuxTextureNode
      .dynamic(
        uniforms.warpTextureSource,
        uniforms.warpTextureSampleDimension,
        warpUv,
        uniforms.warpTextureVolumeSliceZ,
      )
      .rg.sub(0.5)
      .toVar();
    previousUv.addAssign(
      warpVector.mul(uniforms.warpTextureAmount).mul(0.08).mul(warpTextureMask),
    );

    const previous = uniforms.previousTex.sample(
      sampleUvNode(previousUv, uniforms.textureWrap),
    );
    const previousColor = previous.rgb
      .mul(uniforms.decay)
      .mul(previousFrameKept);

    // Internal frame: the warped, decayed previous frame with this frame's
    // geometry drawn over it. Control-driven presets used to blend the two by
    // videoEchoAlpha instead, so a preset without video echo (alpha 0)
    // discarded its history outright: fDecay did nothing and no warp variable
    // could accumulate, because there was never anything left to move. Video
    // echo is a display-stage effect in MilkDrop, not the mechanism that
    // carries feedback. Mirrors the WebGL blend in feedback-manager-shared.ts.
    //
    // The scene colour arrives premultiplied — three.js blends src.rgb times
    // src.a into a target that starts at zero — so this is a straight over,
    // not a mix (a mix darkens covered pixels twice).
    const coverage = clamp(current.a, 0, 1);
    const color = previousColor.mul(float(1).sub(coverage)).add(current.rgb);

    return vec4(clamp(color, vec3(0), vec3(1)), 1);
  })();
}

/**
 * Display-only composite: renders the comp program, color adjustments,
 * overlay, and the post chain over the internal frame into the display
 * target. Mirrors the WebGL split — nothing computed here feeds the next
 * frame.
 */
export function createCompositeOutputNode(
  uniforms: CompositeUniformBag,
  shaderPrograms: {
    warp: MilkdropShaderProgramPayload | null;
    comp: MilkdropShaderProgramPayload | null;
  } = {
    warp: null,
    comp: null,
  },
) {
  const sampleUvNode = createSampleUvNode();
  const sampleAuxTextureNode = createCompositeAuxSampler(uniforms);

  return Fn(() => {
    const hasDirectCompProgram = shaderPrograms.comp !== null;
    const shaderEnv: ShaderNodeEnv = {
      values: new Map<string, ShaderNodeValue>(),
      uniforms,
      sampleUvNode,
      sampleAuxTextureNode,
    };
    const baseUv = uv();

    // MilkDrop's comp stage reads sampler_main as this frame's composited
    // internal image, written by the feedback-blend pass.
    const sampleMainNode = (sampleCoord: any) =>
      uniforms.internalTex.sample(
        sampleUvNode(sampleCoord, uniforms.textureWrap),
      ).rgb;

    const color = sampleMainNode(baseUv).toVar();

    // MilkDrop's video echo is a display effect: the frame is drawn a second
    // time, zoomed by fVideoEchoZoom and flipped per nVideoEchoOrientation,
    // blended over the first by fVideoEchoAlpha. Flipping the feedback sample
    // instead (what this did) rotated the carried history every frame and
    // broke the invariant the effect is defined by — at alpha 0.5 with
    // orientation 3 the output equals its own 180-degree rotation (projectM
    // reference self-correlation 0.9994, ours 0.66 before this).
    const echoUv = applyVideoEchoOrientationNode(
      baseUv.sub(0.5).div(max(uniforms.videoEchoZoom, 0.0001)).add(0.5),
      uniforms.videoEchoOrientation,
    );
    color.assign(
      mix(color, sampleMainNode(echoUv), clamp(uniforms.videoEchoAlpha, 0, 1)),
    );

    // Apply color adjustments in MilkDrop order — before the comp program,
    // matching the WebGL composite pass
    color.assign(hueRotateNode(color, uniforms.hueShift));
    color.assign(applySaturationNode(color, uniforms.saturation));
    color.assign(applyContrastNode(color, uniforms.contrast));
    color.assign(color.mul(uniforms.colorScale));
    color.assign(color.mul(uniforms.tint));

    if (hasDirectCompProgram) {
      color.assign(
        applyDirectCompProgram(
          shaderPrograms.comp,
          shaderEnv,
          // Comp equations address the un-warped screen uv in MilkDrop.
          baseUv,
          color,
          sampleMainNode,
        ),
      );
    }

    // Overlay texture
    const overlaySourceMask = step(0.5, uniforms.overlayTextureSource);
    const overlayReplaceMask = step(0.5, uniforms.overlayTextureMode).mul(
      float(1).sub(step(1.5, uniforms.overlayTextureMode)),
    );
    const overlayBlendMask = step(1.5, uniforms.overlayTextureMode).mul(
      step(0.0001, uniforms.overlayTextureAmount),
    );
    const overlayMask = overlaySourceMask.mul(
      max(overlayReplaceMask, overlayBlendMask),
    );
    // `CompositeUniformBag` is `Record<string, any>`, so `.mul(any)` resolves
    // to the widest overload (vec3) and the uv chain stops being a vec2.
    // These two are `uniform(new Vector2(...))` at their declaration
    // (feedback-manager-webgpu-composite.ts), so saying so here keeps the
    // chain honest without typing all 114 uniforms.
    const overlayUv = baseUv
      .mul(uniforms.overlayTextureScale as TslNode<'vec2'>)
      .add(uniforms.overlayTextureOffset as TslNode<'vec2'>);
    const overlaySample = sampleAuxTextureNode.dynamic(
      uniforms.overlayTextureSource,
      uniforms.overlayTextureSampleDimension,
      overlayUv,
      uniforms.overlayTextureVolumeSliceZ,
    ).rgb;
    const overlayColor = mix(
      overlaySample,
      vec3(1).sub(overlaySample),
      step(0.5, uniforms.overlayTextureInvert),
    );
    const overlayAmount = clamp(uniforms.overlayTextureAmount, 0, 1.5);
    const overlayReplace = overlayColor;
    const overlayMixAmount = clamp(overlayAmount, 0, 1);
    const overlayMix = mix(color, overlayColor, overlayMixAmount);
    const overlayAdd = min(vec3(1), color.add(overlayColor.mul(overlayAmount)));
    const overlayMultiply = color.mul(
      mix(vec3(1), overlayColor, overlayMixAmount),
    );
    const overlaySubtract = max(
      vec3(0),
      color.sub(overlayColor.mul(overlayAmount)),
    );
    const overlayResult = select(
      uniforms.overlayTextureMode.lessThan(1.5),
      overlayReplace,
      select(
        uniforms.overlayTextureMode.lessThan(2.5),
        overlayMix,
        select(
          uniforms.overlayTextureMode.lessThan(3.5),
          overlayAdd,
          select(
            uniforms.overlayTextureMode.lessThan(4.5),
            overlayMultiply,
            overlaySubtract,
          ),
        ),
      ),
    );
    color.assign(mix(color, overlayResult, overlayMask));

    // MilkDrop's own curves — brighten = sqrt, darken = square, solarize =
    // c(1-c)4 — matching the WebGL composite and Butterchurn's shader. The
    // previous approximations changed each curve's shape, and solarize's was
    // wrong at the black end: abs(c - 0.5) * 2 maps 0 to WHITE, so a dark
    // preset with bSolarize rendered as a white field.
    color.assign(
      mix(
        color,
        max(color, vec3(0)).sqrt(),
        clamp(max(uniforms.brighten, uniforms.brightenBoost), 0, 1),
      ),
    );

    color.assign(mix(color, color.mul(color), step(0.5, uniforms.darken)));

    color.assign(
      mix(
        color,
        color.mul(float(1).sub(color)).mul(4.0),
        clamp(max(uniforms.solarize, uniforms.solarizeBoost), 0, 1),
      ),
    );

    // Invert
    color.assign(
      mix(
        color,
        vec3(1).sub(color),
        clamp(max(uniforms.invert, uniforms.invertBoost), 0, 1),
      ),
    );

    // Darken center
    const centerDist = baseUv.sub(0.5).length();
    const centerMask = clamp(float(1).sub(centerDist.mul(1.4)), 0, 1);
    const centerMultiplier = float(1).sub(
      smoothstep(0, 0.35, centerMask).mul(0.03),
    );
    color.assign(
      color.mul(
        mix(float(1), centerMultiplier, step(0.5, uniforms.darkenCenter)),
      ),
    );

    // Vignette
    const vigEnabled = step(0.01, uniforms.vignette);
    const vigDist = baseUv.sub(0.5).length();
    const vigAmount = clamp(
      float(1).sub(vigDist.mul(float(1).add(uniforms.vignette.mul(0.8)))),
      0,
      1,
    );
    color.assign(color.mul(mix(vec3(1), vec3(vigAmount), vigEnabled)));

    // Chromatic aberration
    const chromaEnabled = step(0.01, uniforms.chromaticAberration);
    const chromaDir = baseUv
      .sub(0.5)
      .mul(uniforms.chromaticAberration.mul(0.02));
    const chromaR = sampleFeedbackTarget(
      uniforms.internalTex,
      baseUv.add(chromaDir),
    ).r;
    const chromaB = sampleFeedbackTarget(
      uniforms.internalTex,
      baseUv.sub(chromaDir),
    ).b;
    color.assign(mix(color, vec3(chromaR, color.g, chromaB), chromaEnabled));

    // Red-blue stereo
    const stereoEnabled = step(0.5, uniforms.redBlueStereo);
    const stereoOffset = float(0.003).add(uniforms.signalEnergy.mul(0.003));
    const leftStereo = uniforms.internalTex.sample(
      sampleUvNode(baseUv.sub(vec2(stereoOffset, 0)), uniforms.textureWrap),
    ).rgb;
    const rightStereo = uniforms.internalTex.sample(
      sampleUvNode(baseUv.add(vec2(stereoOffset, 0)), uniforms.textureWrap),
    ).rgb;
    const stereoColor = vec3(leftStereo.r, rightStereo.g, rightStereo.b);
    color.assign(mix(color, stereoColor, stereoEnabled.mul(0.85)));

    // Gamma stays a power at the END of the chain, matching the WebGL
    // composite. See the note there: the exponent form is what projectM was
    // measured to do, and moving it to Butterchurn's position regressed the
    // comp-shader references hard.
    color.assign(
      pow(
        max(color, vec3(0)),
        vec3(float(1).div(max(uniforms.gammaAdj, 0.0001))),
      ),
    );

    // Post-processing pass (WebGPU full-path equivalents of WebGL passes)
    // Only pointwise effects run in-pass. The old in-pass bloom, chromatic
    // aberration, and afterimage nodes sampled internalTex / previousTex —
    // the PRE-COMP internal image — so whenever the postprocessing profile
    // enabled them they replaced comp-program output channels with
    // internal-image pixels (chroma alone turned every grayscale comp preset
    // green by zeroing R/B). Bloom and chroma now run in the present pass
    // over the COMPOSITED frame.
    color.assign(applyPostFilmGrainNode(uniforms)(color));

    // Afterimage accumulator (THREE.AfterimagePass semantics): the history
    // texture is last frame's composited display frame — the retired half of
    // the display ping-pong, never the feedback chain. The max() is
    // pointwise, so it is safe in-pass; inserting a separate pass between
    // composite and present trips a Dawn TextureBinding|RenderAttachment
    // synchronization-scope error. Runs before the present pass's bloom and
    // chroma (WebGL orders bloom before afterimage; the trails there don't
    // re-bloom either, so the visible difference is negligible).
    If(step(0.0001, uniforms.postAfterimageDamp), () => {
      const history = sampleFeedbackTarget(
        uniforms.displayHistoryTex,
        baseUv,
      ).rgb;
      const damped = history
        .mul(uniforms.postAfterimageDamp)
        .mul(step(vec3(0.1), history));
      color.assign(max(color, damped));
    });

    return vec4(max(color, vec3(0)), 1);
  })();
}

function applyPostFilmGrainNode(uniforms: CompositeUniformBag) {
  return Fn(([baseColor]: [any]) => {
    const sampleUv = uv();
    const amount = uniforms.postFilmGrainAmount;
    const enabled = step(0.0001, amount);
    const outColor = baseColor.toVar();

    If(enabled, () => {
      const resolutionNoise = sampleUv
        .mul(vec2(uniforms.texsize.x, uniforms.texsize.y))
        .add(uniforms.signalTime.mul(1000));
      const hashed = fract(
        sin(dot(resolutionNoise, vec2(12.9898, 78.233))).mul(43758.5453),
      );
      // FilmPass semantics (three's FilmShader): multiplicative grain scaled
      // by the pixel itself — base * (1 + intensity * clamp(0.1 + noise)).
      // The old additive ±amount grain stamped a visible dot field over
      // bright frames that WebGL's FilmPass never shows.
      const grain = clamp(hashed.add(0.1), 0, 1).mul(amount);
      outColor.assign(baseColor.mul(grain.add(1)));
    });

    return outColor;
  });
}
