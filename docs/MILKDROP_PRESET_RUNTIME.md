# MilkDrop Preset Runtime

## What this runtime owns

- Preset loading, compilation, and live field patching.
- Shared audio-driven signals.
- Shared input and gesture normalization.
- Shared device-motion signals when the active preset uses them.

Use this runtime when changing the shipped MilkDrop experience instead of re-introducing a separate visualizer stack.

## Execution limits

Preset equations are untrusted code: they arrive in share links, generated
presets and imported files. Two limits apply, and they bound different things.

- **Iterations.** `FRAME_LOOP_ITERATION_BUDGET` (`src/js/milkdrop/vm.ts`)
  gives one frame's programs 2,097,152 loop passes between them. The JIT and
  the CSP interpreter both charge the shared `MilkdropLoopBudget`, so a
  `while(1)` in per-pixel code cannot run the per-call cap once per vertex.
- **Wall-clock time.** `FRAME_EXECUTION_DEADLINE_MS`
  (`src/js/milkdrop/execution-deadlines.ts`) is the hard half. Loops
  check the deadline periodically (more often for large bodies), and the VM
  checks it before every program call, so once a step has spent its window the
  remaining per-vertex and per-sample calls are skipped. `step()` and
  `stepAsync()` reset the window each frame; `reset()` gives init programs
  `INIT_EXECUTION_DEADLINE_MS` instead of lifting the limit. `getExecutionBudgetExceeded()`
  reports a truncated step.

The ceilings are protection, not targets. They stop a hostile or pathological
preset from holding the main thread for seconds; they do not make every
operation bounded. Compilation, GPU shader work and the geometry built after
the programs run have their own costs and are not covered by the deadline.
Full isolation of the live render path would need a terminable worker, and
that path is synchronous, so it remains a separate design. The one execution
surface that does run in a terminable worker today is the generated-preset
reactivity probe (`probePresetReactivityIsolated`): it compiles and steps the
untrusted source in a worker and terminates it on a timeout.

## Signal contract for preset authors

Preset equations can read the existing audio/time globals plus these shared interaction signals:
- `inputX` / `input_x`, `inputY` / `input_y`
  - Normalized centroid from `-1..1`.
- `inputDx` / `input_dx`, `inputDy` / `input_dy`
  - Per-frame drag delta in normalized coordinates.
- `inputSpeed` / `input_speed`
  - Magnitude of the current drag delta.
- `inputPressed` / `input_pressed`
  - `1` while the primary interaction is pressed.
- `inputJustPressed` / `input_just_pressed`
  - `1` on the frame a press begins.
- `inputJustReleased` / `input_just_released`
  - `1` on the frame a press ends.
- `inputCount` / `input_count`
  - Active pointer count.
- `gestureScale` / `gesture_scale`
  - Pinch scale relative to the gesture anchor.
- `gestureRotation` / `gesture_rotation`
  - Rotation delta in radians relative to the gesture anchor.
- `gestureTranslateX` / `gesture_translate_x`, `gestureTranslateY` / `gesture_translate_y`
  - Gesture centroid translation relative to the anchor.
- `motionX` / `motion_x`, `motionY` / `motion_y`, `motionZ` / `motion_z`
  - Device-orientation-derived gravity vector for motion-led presets.
- `motionEnabled` / `motion_enabled`
  - `1` when motion permission is active and the toy is currently using tilt input.
- `motionStrength` / `motion_strength`
  - Magnitude of the horizontal motion vector used by the preset.

Both camelCase and snake_case aliases are exposed so preset equations can stay readable without forcing one naming style.

## Metadata sync workflow

`bun run check:readme-claims` keeps the README's visible preset count aligned with `public/milkdrop-presets/catalog.json` and blocks selected shipped-feature wording that exceeds current implementation evidence.

## Catalog id contract

Every entry in `public/milkdrop-presets/catalog.json` must have a unique `id`. Ids are the key for React lists, `Object.fromEntries` lookups, the SEO route map in `scripts/generate-seo.ts`, the search index, and the `.milk` filename on disk — a repeat silently drops one of the pair instead of failing, so `bun run check:catalog-integrity` rejects duplicates outright.

`scripts/import-butterchurn-presets.ts` derives Butterchurn ids from `slugify(<source filename>)`, which collapses every non-alphanumeric run to `-`. The upstream corpus ships filenames that differ only in those characters (`_Geiss - Desert Rose 2` vs `Geiss - Desert Rose 2`, `Rovastar & Unchained - …` vs `Rovastar + Unchained - …`), so slugs collide. `assignPresetIds()` resolves this deterministically across the whole sorted file list, independent of what the catalog already contains:
- the first filename (ASCII sort) for a slug keeps the bare slug;
- a later filename whose bytes are identical is a true duplicate of the upstream corpus and is not imported at all;
- a later filename whose bytes differ is a genuinely distinct preset and gets `-alt`, then `-alt-2`, and so on.

The `-alt` suffix is therefore load-bearing, not cosmetic: `geiss-desert-rose-2` and `geiss-desert-rose-2-alt` are different presets with different warp shaders and base values. Assigning ids over the full file list — rather than only over newly seen files — is what keeps a re-import from renaming already-published ids.

## WebGPU descriptor rollout flags

Each WebGPU descriptor optimization can be switched per session with a query param or a `localStorage` key. Query params take `1`/`0` (also `true`/`false`, `on`/`off`); storage keys also take `enabled`/`disabled`. Defaults come from `DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS` in `src/js/milkdrop/webgpu-optimization-flags.ts`, and `resolveMilkdropWebGpuFeatureRouting` in `src/js/milkdrop/webgpu-query-override.ts` then turns features off for the safe WebGPU path (low-power phones) and the compatibility adapter.

| Flag             | Query param (`localStorage`: `stims:experiments:` + same name) | Default        | Purpose                                                                                                                                                                                                                                                                                                                       |
| ---------------- | -------------------------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Main wave        | `milkdrop-webgpu-main-wave`                                    | On (full path) | Descriptor-backed main-wave rendering.                                                                                                                                                                                                                                                                                        |
| Custom waves     | `milkdrop-webgpu-custom-waves`                                 | On (full path) | Authored custom-wave descriptor uploads.                                                                                                                                                                                                                                                                                      |
| Mesh field       | `milkdrop-webgpu-mesh`                                         | On (full path) | Procedural mesh descriptors and per-pixel field programs.                                                                                                                                                                                                                                                                     |
| Motion vectors   | `milkdrop-webgpu-motion-vectors`                               | On (full path) | Procedural motion-vector descriptors.                                                                                                                                                                                                                                                                                         |
| Feedback shaders | `milkdrop-webgpu-feedback`                                     | On (full path) | Native TSL feedback: warp and comp shaders run directly. Off, the feedback loop still runs, but on the uniform-only controls approximation instead of the authored shader bodies, which is how a feedback bug is bisected. The safe path and `?renderer=webgl` also turn it off (`shouldEnableNativeMilkdropWebGpuFeedback`). |
| WebGL fallback   | `milkdrop-webgpu-fallback`                                     | Off            | When on, any preset whose plan routes to WebGL is reloaded there. When off, only presets with genuinely unsupported features fall back; feedback-compatibility presets run natively. Certification sessions (`?renderer=webgpu&corpus=certification`) force it off unless set explicitly.                                     |
| Compute VM       | `milkdrop-webgpu-compute-vm`                                   | Off            | Runs per-frame equations as WebGPU compute. Upload, dispatch and readback cost 0.7–6.3 ms a frame against 0.05–0.75 µs for the CPU JIT (`bun run lab:vm-tier-bench`, 2026-11-04). Never on the compatibility adapter.                                                                                                           |
| Render bundles   | `milkdrop-webgpu-render-bundles`                               | Off            | Records static draws as WebGPU render bundles. An A/B on hardware on 2026-10-11 found no cadence effect ([Runtime performance](./RUNTIME_PERFORMANCE.md)).                                                                                                                                                                    |
| Branch desugar   | `milkdrop-webgpu-branch-desugar`                               | On             | Flattens `if`/`else`, loops whose count is known or has a provable limit, and one-line helper functions, so those shader bodies execute directly. Two presets are still outside it: `martin-orbit-trap-playground` moves its loop counter, and `cotc-royal-mashup-395` has a helper with several statements.                  |

When a WebGPU session runs with a flag that differs from what the defaults resolve to on the same path, the runtime sets the engine snapshot's `status` to `WebGPU rollout flags active: ...`, naming each one and its value (`directFeedbackShaders off, renderBundles on`). Defaults never trigger it: not the three flags that are off by default, and not the features the safe path turns off. An override the path ignores, such as the compute VM on the compatibility adapter, is not listed either. The workspace toast suppresses the message, so it never shows on stage, and the next runtime status (`Loaded …`) replaces it in the snapshot. `__stims_agent.getState().statusLog` still records it, with `source: 'runtime'`: the runtime hands every status it sets to the shell's agent log as it sets it.

`src/js/milkdrop/renderer-execution-plan.ts` is the runtime decision point for applying these flags to a compiled descriptor plan. The same plan result drives backend fallback checks, the effective descriptor plan stored by the renderer core, and the WebGPU adapter feedback-manager mode. The plan also exposes `disabledFeatures`, `statusLabels`, and structured fallback reasons such as `descriptor-feedback` so overlays, tests, and telemetry can report the same decision.

The feedback mode is `webgpu-native` on the full WebGPU path, `none` on the safe path, and `webgl-shared` on WebGL. Native feedback has been on by default since 2026-08-06 (`789c1e9a`). `?milkdrop-webgpu-feedback=0` leaves the mode at `webgpu-native` and changes what the composite runs: its shader execution drops from `direct` to `controls`. `getState().shaderExecution` is the compiler's per-backend verdict and does not change with the flag. `getState().appliedShaderExecution` is what the adapter handed the feedback manager on the last presented frame, so it reads `controls` under the flag and `off` on the safe path, where no feedback manager exists. It is null from each preset load until a frame has been presented, and while a WebGL warp/comp swap is still compiling.

## JIT performance contract

`packages/milkdrop-toolchain/src/expression-jit.ts` compiles EEL2 blocks as whole JavaScript
functions. Per-point and per-pixel callers may deliberately use the same object
for the engine environment and local scope. In that aliased case, an ordinary
local assignment must write the property once; mirroring it through both
references repeats the same hot-loop work. `q` registers and `megabuf` /
`gmegabuf` targets retain their explicit environment/store behavior.

The runtime performance harness compares changes at a fixed adaptive-quality
step. The configured benchmark lock and the live-performance hold are separate:
releasing a temporary live hold must not resume adaptation when
`?lockQualityStep=` is present. See
[`RUNTIME_PERFORMANCE.md`](./RUNTIME_PERFORMANCE.md) for the measured result,
comparison contract, and reproduction command.

## Shader execution classification

Direct shader payloads keep a separate execution classification in `packages/milkdrop-toolchain/src/compiler/shader-execution-classification.ts`. Runtime consumers should use this helper instead of checking `supportedBackends`, `rawGlsl`, and `requiresControlFallback` directly. The current categories are:
- `backend-executable`
- `backend-executable-with-control-fallback`
- `control-fallback-required`

## Testing expectations

Use both layers:
- Fast logic coverage in unit tests for compiler/runtime helpers, rollout-flag gating, and representative descriptor fixtures.
- Browser-backed interaction coverage in `tests/e2e/agent-integration.test.ts` for the shipped visualizer flow.
- JIT/interpreter differential coverage plus the aliased-scope write-count
  regression in `packages/milkdrop-toolchain/tests/milkdrop-program-jit.test.ts`.
- For compatibility-specific sweeps, run `bun run test -- --profile compat` so the descriptor rollout fixtures and guard tests execute with the broader corpus checks.
