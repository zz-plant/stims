---
phenomenon: reaction-diffusion
experience: Living Geometry
status: needs-measurement
preset: stims-living-geometry
presetHash: e8bccdc9
webgpuAttempt: unverified
limit: precision
evidence: none
---

# Reaction-diffusion: admission record

## 1. Target

Living Geometry ([REFERENCE_EXPERIENCES.md](../REFERENCE_EXPERIENCES.md)): spots, stripes and mazes that grow from local rules and keep changing for minutes without collapsing or repeating. Its declared controls are Speed (0.1 to 1 reaction steps per frame), Growth (feed rate F, 0.02 to 0.06), Order (kill rate k, 0.045 to 0.07), Diffusion ratio (1.5 to 4), Scale (0.75x to 2x), Persistence (0 to 1) and Perturbation. Advection is wanted and not offered yet.

The property that matters is that the pattern stays alive: after ten minutes at any setting inside the bounds, it still has structure and still changes.

## 2. Attempt

`stims-living-geometry`, source hash `e8bccdc9` (revision 2), written for #1789. It runs one explicit Euler step of the Gray-Scott model in the warp shader each frame, with the two chemicals in the red and green channels of the feedback buffer. For the first quarter second it scatters small patches of the second chemical over the field (U = 0.5, V = 0.25 on about 15% of 6-texel cells), the usual Gray-Scott start.

Revision 1 had no such start, only the drifting seed, and grew no pattern: the seed's steady push holds one small spot full, and a spot held that way never spreads. The scene stayed near black (mean luminance 0.003) in the cloud browser and on an Apple M1 Max alike, and a float simulation of the same update stalled the same way. With the scattered start the field fills with spots and short worms within five seconds in the cloud browser (2026-12-04). The perceptual capture of revision 2 in the cloud browser gives mean luminance 0.043, luminance change rate 0.004 and edge density 0.037 over seconds 10 to 15. That is a starting point for section 3, not its measurement, which needs ten minutes at the control corners.

It is marked as supported on WebGL and WebGPU, but [the reference doc](../REFERENCE_EXPERIENCES.md) notes that the WebGPU safe path can route feedback shaders differently. Nobody has confirmed it on the full WebGPU path yet, so `webgpuAttempt` is `unverified`.

## 3. Measured shortfall

Not measured yet. Revision 1's dark frame was the missing start, not precision, so it is not evidence either way. This is the cheapest record to settle, so it should be measured first. The measurement to make: run the scene for ten minutes at the corners of Growth and Order, on each backend, and track the perceptual lab's persistence, edge density and luminance change rate over time. A collapse shows as edge density falling toward zero, or change rate falling to nothing while the parameters say the pattern should still move.

The record is admitted only if the pattern collapses or freezes inside the declared bounds because the stored chemical values lose precision. If it stays alive on both backends, the record is closed.

## 4. Why it is structural

Suspected, not shown. Gray-Scott needs small differences between neighbouring concentrations to survive thousands of steps. The feedback buffer stores colour, and if a backend keeps it at 8 bits per channel, each step rounds the concentrations to one of 256 levels. Rounding errors that small can still stall the reaction or flatten it. The model also wants more state than two channels give once advection is added, as the reference doc's capability gaps note.

Both backends ask for a 16-bit float feedback buffer (`useHalfFloatFeedback` in `src/js/milkdrop/backend-behavior.ts`), so 8-bit rounding shouldn't apply where the device grants it. If that holds on real devices, precision isn't the limit and a better preset is the fix. That is why this needs a measurement before anything is built.

## 5. Native cost

Not estimated. No simulation is proposed until sections 3 and 4 are shown.

## Decision

Open. Waits on the measurement in section 3, which needs a browser.
