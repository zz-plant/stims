/**
 * Reads the GPU's name once and sorts the ones known to struggle with the
 * MilkDrop feedback loop, so a cheap laptop or Chromebook starts on a lighter
 * quality preset instead of Balanced.
 *
 * Core count and device memory alone miss most of these machines: a 4-core,
 * 8 GB laptop with Intel UHD 620 graphics looks "high" by those signals, yet
 * its GPU fills a fraction of the pixels an Apple M-series or discrete card
 * does. The name is the one signal that says so before the first frame.
 *
 * Only a starting point: the class only lowers the first-run preset and the
 * adaptive controller's initial step, and the user can raise either by hand.
 * An unknown or masked name ("Apple GPU", "WebKit WebGL") classifies as null
 * and changes nothing.
 */

export type WeakGpuClass = 'low' | 'mid' | null;

/** Software rasterizers and GPUs a generation or more behind today's cheapest
 * laptops: start on Battery saver. */
const LOW_PATTERNS: readonly RegExp[] = [
  /swiftshader|llvmpipe|lavapipe|softpipe|software|basic render/i,
  /\bmali-(?:4\d\d|t[6-8]\d\d)\b/i,
  /\badreno\D{0,12}(?:3\d\d|4\d\d|50\d)\b/i,
  /\bpowervr\b.*\b(?:sgx|ge8\d{3}|gx6\d{3})\b/i,
  // Atom, Celeron and Pentium Silver graphics (Gemini Lake and older).
  // Firefox's sanitized "Intel(R) HD Graphics, or similar" has no number and
  // covers every Intel GPU, so it falls through to the mid class.
  /\bintel\b.*\bu?hd graphics (?:4\d\d|50\d|60[05])\b/i,
];

/** Common integrated and low-end mobile GPUs: start on the lighter TV preset. */
const MID_PATTERNS: readonly RegExp[] = [
  /\bintel\b.*\bu?hd graphics\b/i,
  /\bintel\b.*\biris(?:\(r\))? (?:plus|pro|graphics \d)/i,
  /\bmali-g(?:3\d|5\d|6[0-8]|7[12])\b/i,
  /\badreno\D{0,12}(?:5\d\d|6[0-3]\d)\b/i,
  /\bpowervr\b/i,
  /\bradeon(?:\(tm\))? (?:r[2-7]|vega [3-8])\b/i,
];

export function classifyGpuName(name: string | null | undefined): WeakGpuClass {
  if (!name) {
    return null;
  }
  if (LOW_PATTERNS.some((pattern) => pattern.test(name))) {
    return 'low';
  }
  if (MID_PATTERNS.some((pattern) => pattern.test(name))) {
    return 'mid';
  }
  return null;
}

let cachedGpuName: string | null | undefined;

/**
 * The GPU's name as WebGL reports it: the unmasked renderer where the browser
 * still offers it, otherwise RENDERER (Firefox returns a sanitized but still
 * useful name there; Safari returns "Apple GPU"). Read from a throwaway
 * context that is released at once, and cached for the tab.
 */
export function getGpuName(): string | null {
  if (cachedGpuName !== undefined) {
    return cachedGpuName;
  }
  cachedGpuName = readGpuName();
  return cachedGpuName;
}

function readGpuName(): string | null {
  if (typeof document === 'undefined') {
    return null;
  }
  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl2') ??
      canvas.getContext('webgl')) as WebGLRenderingContext | null;
    if (!gl) {
      return null;
    }
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const name = debugInfo
      ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return typeof name === 'string' && name.length > 0 ? name : null;
  } catch {
    return null;
  }
}

export function getWeakGpuClass(): WeakGpuClass {
  return classifyGpuName(getGpuName());
}

/** Test seam: sets the name the next reads return, or clears it (undefined). */
export function setGpuNameForTests(name: string | null | undefined) {
  cachedGpuName = name;
}
