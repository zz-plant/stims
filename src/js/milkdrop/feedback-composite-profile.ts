/**
 * Knobs for the present-pass preset-transition dissolve. Both the WebGL
 * fragment shader (feedback-manager-shared.ts) and the WebGPU TSL node
 * (feedback-manager-webgpu-present.ts) build their pattern from these values, so
 * tuning here keeps the two backends visually identical.
 *
 * The pattern is two octaves of value noise sampled in aspect-corrected UV
 * space (so patches are round on any screen). Each pixel flips from the saved
 * frame to the live preset when the eased transition alpha crosses that
 * pixel's pattern value, feathered over `band`.
 */
export const MILKDROP_BLEND_DISSOLVE = {
  /** Coarse-octave frequency: roughly how many patch cells span the screen
   * height. Lower reads as a broad plasma sweep; higher as confetti. */
  coarseScale: 3.5,
  /** Fine-octave frequency; breaks up the coarse cells' straight edges.
   * Keep a non-integer ratio to coarseScale so the grids never align. */
  fineScale: 8.5,
  /** Share of the pattern taken by the coarse octave (fine gets the rest).
   * Higher favors large connected regions over speckle. */
  coarseWeight: 0.68,
  /** UV offset decorrelating the fine octave from the coarse one. */
  fineOffset: 31.7,
  /** Half-width of the feathered flip edge, in pattern units. Wider is
   * softer and approaches the old uniform crossfade; narrower is a hard
   * wipe that can shimmer on high-contrast presets. */
  band: 0.22,
  /** Peak zoom applied to the saved frame as it dissolves out. The saved
   * side is a static snapshot; without any motion it reads as the view
   * freezing for the whole blend. A slow zoom keeps every pixel on screen
   * moving while the live preset takes over. 0 disables the drift. */
  savedZoomDrift: 0.08,
} as const;
