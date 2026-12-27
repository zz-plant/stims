/**
 * Shared WebGPU experiment flag parsing and storage keys.
 *
 * Both the safe-path query override and the optimization-flag resolver read
 * the same `stims:experiments:milkdrop-webgpu-*` keys and accept the same
 * boolean spellings; keeping them here stops the two parsers and key tables
 * from drifting apart.
 */

export const MILKDROP_WEBGPU_OPTIMIZATION_STORAGE_KEYS = {
  proceduralMainWave: 'stims:experiments:milkdrop-webgpu-main-wave',
  proceduralCustomWaves: 'stims:experiments:milkdrop-webgpu-custom-waves',
  proceduralMesh: 'stims:experiments:milkdrop-webgpu-mesh',
  proceduralMotionVectors: 'stims:experiments:milkdrop-webgpu-motion-vectors',
  directFeedbackShaders: 'stims:experiments:milkdrop-webgpu-feedback',
  descriptorFallbackToWebgl: 'stims:experiments:milkdrop-webgpu-fallback',
  gpuComputeVM: 'stims:experiments:milkdrop-webgpu-compute-vm',
  renderBundles: 'stims:experiments:milkdrop-webgpu-render-bundles',
  shaderBranchDesugar: 'stims:experiments:milkdrop-webgpu-branch-desugar',
} as const;

const ENABLED_FLAG_VALUES = ['1', 'true', 'on', 'yes', 'enabled'];
const DISABLED_FLAG_VALUES = ['0', 'false', 'off', 'no', 'disabled'];

/** Parse an experiment flag value; unknown or absent returns null. */
export function parseOptionalBooleanFlag(
  value: string | null | undefined,
): boolean | null {
  if (!value) {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (ENABLED_FLAG_VALUES.includes(normalized)) {
    return true;
  }
  if (DISABLED_FLAG_VALUES.includes(normalized)) {
    return false;
  }
  return null;
}
