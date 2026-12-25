# Frontier scorecard and autonomous loop

The owner asked for a plan to chase Stims' frontier bets iteratively, using
this Mac (M1 Max, 64 GB, Metal WebGPU) as the hardware oracle. This file is
the memory of that loop: what each frontier is worth, how it is measured, and
where the next slice starts. [`ROADMAP.md`](./ROADMAP.md) keeps product
priorities; [`RUNTIME_PERFORMANCE.md`](./RUNTIME_PERFORMANCE.md) keeps measured
performance evidence.

## The loop

1. **Pick** the top unmet gap with `bun run frontier:report` (or
   `-- --json`) and the slice list below.
2. **Freeze** the baseline: preset set, renderer (`apple/metal-3`), quality
   lock, trial count.
3. **Implement** in its own worktree (`bun run worktree:new -- <slice>`) with a
   failing test or fixture first.
4. **Gate** with `bun run verify --changed`.
5. **Measure on hardware** with `STIMS_GPU_RENDER=1` and Metal, serialized:
   `lab:profile`, `lab:backend-diff`, `parity:*`, `lab:visual`. Never draw
   frame-time conclusions from SwiftShader.
6. **Open a PR** with the evidence table and whether the owner asked for it.
7. **Record** the outcome in this file or the evidence doc the slice belongs
   to, including negative results.

Constraints: the daily check is the only scheduled job; do not add another
without an owner override. The hobby PR budget still applies to unasked work.
No paid services, Workers, bindings or new optional API routes.

## Hardware oracle

| Asset               | Use                                                      | Guardrail                                                                     |
| ------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| M1 Max Metal WebGPU | GPU captures, frame-time profiling, parity, export       | `STIMS_GPU_RENDER=1`; confirm the adapter is `apple/metal-3`, not SwiftShader |
| 120 Hz display      | Headroom and cadence checks; 60/30 fps export comparison | Lock quality step, alternate trial order, report median and spread            |
| 10 cores / 64 GB    | Parallel worktrees, tests, local builds, local models    | Serialize GPU measurement runs                                                |
| Local Ollama models | Proposal/retrieval/analysis only; never scoring          | Frozen datasets and prompts; deterministic evaluator judges                   |
| Daily check         | Real-GPU regression watch for queued presets             | 5 min/day, owner-approved versions, queue entries in PRs                      |

## Frontier bets

| Frontier                     | North-star metric                                                                     | Evaluator                                                                                                    | Current status (2026-12-25)                                                                                                                                                                                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **GPU equation runtime**     | CPU per-pixel and per-point fallbacks; differential pass rate; frame time             | `bun run frontier:report`, `bun run test tests/unit/gpu-field-tier-differential.test.ts`, `lab:backend-diff` | Bundled catalog: 1100/1102 per-pixel presets lower; the 2 fallbacks are `exec2` and `gmegabuf` semantics. Enabled custom-wave per-point programs: 429/1232 lower; 748 blocked by carried point state (sequential loop semantics), 28 other, 19 buffer read, 8 random draw. |
| **Deterministic export**     | Frame-exactness against stepped frames; codec matrix; A/V sync                        | `bun run lab:export-determinism`                                                                             | First slice shipped: 9:16 1080p, 12 stepped frames → WebCodecs VP9 → decode back, 0 ms timestamp error, 0.14/255 mean signature diff on `rovastar-parallel-universe`; `eos-apocalypse` passes on WebGPU and WebGL. Audio muxing, 1:1/4K and the Record panel are next.     |
| **Closed-loop AI remix**     | Held-out compile rate, preservation, rendered similarity, latency, accept/reject rate | `lab:edit-eval`, `lab:generation-bench`, `lab:dataset`                                                       | Foundation shipped (episode store, reference finder, diff review, AI run history/revert); frozen baseline pending.                                                                                                                                                         |
| **Preset debugger**          | Browse → edit → diagnose → compare → export success; time-to-diagnosis                | `tests/e2e/open-one-up.test.ts` extension, screenshots                                                       | Live WGSL inspection and tier-diff pending.                                                                                                                                                                                                                                |
| **Semantics / parity floor** | Promoted results passing; regressions traced; repaired classes                        | `bun run frontier:report`, `bun run parity:suite`, daily-check queue                                         | Promoted results: 2 fail, 1 reference-no-signal; last full 13-reference suite: 1 pass, 10 fail, 2 no-signal (`MILKDROP_PROJECTM_PARITY_PLAN.md#current-scoreboard`).                                                                                                       |

## Baseline (2026-12-25, `bun run frontier:report`)

- GPU per-pixel lowering: **1100/1102** bundled presets (99.8%). The two CPU
  fallbacks are `fumbling-foo-flexi-martin-orb-unchained-star-nova-v7b`
  (`exec2`) and `martin-carpet-weaver` (`gmegabuf`), both documented
  deliberate boundaries in `RUNTIME_PERFORMANCE.md`.
- GPU per-point lowering: **460/1232** enabled custom waves (37.3%).
  Blockers: **748 carried point state**, 19 buffer read, 5 random draw.
  A signal-named local (`vol`, `bass`, …) assigned before any read now lowers
  as a temporary (+31 waves, 429 → 460); a read before assignment still keeps
  the program on the CPU path.
- Promoted parity results: 2 fail, 1 reference-no-signal; the 13-reference
  suite scoreboard (2026-12-21) is 1 pass / 10 fail / 2 no-signal.
- Decision for slice 1: carried per-point state is a sequential loop over
  samples (MilkDrop keeps variables between points). WebGPU has no ordered
  invocation guarantee, and a single-invocation sequential compute loop would
  underuse the GPU for 512–2048 samples; keep these waves on the CPU JIT and
  record them as a documented boundary rather than a lowering target. The
  signal-named-local class (28 waves) was fixed in this slice; what remains
  is carried state, buffer reads and random draws.

## Slice order

1. **GPU equation runtime.** Classify each remaining CPU fallback from
   `frontier:report` and decide per class: fix the semantics or record a
   documented exception. The two bundled per-pixel fallbacks are the nested
   `exec2` case and the `gmegabuf` read already documented in
   [`RUNTIME_PERFORMANCE.md`](./RUNTIME_PERFORMANCE.md#deliberate-boundaries);
   do not "fix" them by changing output. Then measure the GPU-resident VM
   spike (persistent storage buffers, zero readback) on this Mac.
2. **Deterministic export.** `bun run lab:export-determinism` now pumps
   fixed-clock frames through `renderFrames({ holdAfterPump })`, captures each
   stepped frame, encodes with WebCodecs and decodes back to check frame count,
   timestamps, codec support and signature diff. Next: add audio muxing and A/V
   offset, then 1:1 and 4K60, then wire the Record panel.
3. **Closed-loop AI remix.** Freeze one family-held-out split from
   `lab:dataset`; score current controls against retrieve → propose diff →
   compile → render → measure → accept/reject with local models and the Mac
   GPU.
4. **Preset debugger.** Finish live WGSL inspection, dataflow overlays, tier
   diff and per-statement watch; verify the browse → edit → diagnose → compare
   → export workflow end to end.
5. **Semantics / parity floor.** Trace the promoted failures to commits,
   minimize fixtures, fix one class per slice, and queue affected presets in
   `scripts/daily-check-queue.json` so the daily check confirms on real
   hardware.
