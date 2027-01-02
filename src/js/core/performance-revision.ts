/** Local performer intent token. Existing ramps/modulators do not advance it. */
function createSessionId(): string {
  const cryptoObj = globalThis.crypto;
  if (typeof cryptoObj?.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  if (typeof cryptoObj?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

const session = createSessionId();
let revision = 0;
let frameDepth = 0;
export function markPerformanceMutation(): void {
  if (!frameDepth) revision += 1;
}
export function getPerformanceRevision(): string {
  return `${session}:${revision}`;
}
/** A frame of an already accepted gesture, not a new performer instruction. */
export function applyPerformanceFrame(operation: () => void): void {
  frameDepth += 1;
  try {
    operation();
  } finally {
    frameDepth -= 1;
  }
}
