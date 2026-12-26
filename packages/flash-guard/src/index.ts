/**
 * flash-guard: WCAG 2.3.1 flash analysis for frame sequences, and a live
 * governor that keeps a canvas under the threshold while it is being shown.
 *
 * Offline: `analyzeRgbaFrames` (pixels) or `analyzeFlashTimeline`
 * (luminance grids) -> `FlashAnalysis` -> `classifyFlashRisk`.
 * Live: `createFlashController({ canvas, applyLuminanceScale })`, or drive
 * `createFlashGovernor()` yourself with one luminance grid per frame.
 */
export {
  analyzeFlashEvents,
  analyzeFlashTimeline,
  type FlashAnalysis,
  type FlashAnalysisInput,
  type FlashCountInput,
  flashSwing,
} from './analysis.ts';
export {
  FLASH_CALM_BRIGHTNESS,
  FLASH_CALM_CONTRAST,
  FLASH_CALM_ENTER_SCALE,
  FLASH_CALM_EXIT_SCALE,
  flashCalmFilter,
} from './calm.ts';
export {
  createBrightnessFilterApplier,
  createFlashController,
  type FlashController,
  type FlashControllerOptions,
  type FrameListener,
  MIN_SAMPLE_INTERVAL_MS,
} from './controller.ts';
export {
  analyzeRgbaFrames,
  createFlashFrameCounter,
  type FlashFrameCounter,
  type FlashFrameCounterOptions,
  type RgbaFrame,
} from './frames.ts';
export {
  createFlashGovernor,
  type FlashGovernor,
  type FlashGovernorDecision,
  type FlashGovernorOptions,
  type FlashRedField,
  type FlashSampleOptions,
  MIN_USEFUL_GRID,
  primingHoldForMeasurement,
  RECOMMENDED_GRID,
  RECOMMENDED_SAMPLE_DENSITY,
} from './governor.ts';
export {
  classifyFlashRisk,
  describeFlashRisk,
  type FlashMeasurement,
  type FlashRiskLevel,
} from './risk.ts';
export {
  createFlashSampler,
  createMainThreadFlashReader,
  type FlashGridCallback,
  type FlashOffThreadJudge,
  type FlashSampler,
  type FlashSamplerOptions,
  MAX_CAPTURES_IN_FLIGHT,
} from './sampler.ts';
export * from './thresholds.ts';
