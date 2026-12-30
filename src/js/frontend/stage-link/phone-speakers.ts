/**
 * Keeps the AI's music audible on a phone.
 *
 * - An iPhone switched to silent mutes sound that a page makes itself, unless
 *   the page says it plays music (`navigator.audioSession`, iOS 16.4 and up).
 * - A call or an alarm takes the sound away. It comes back when the page is in
 *   front again, or at the next touch where the browser wants one. A touch
 *   counts for that when the finger lifts, not when it lands.
 * - Safari can say the sound is running while its clock stands still (WebKit
 *   bug 263627). Stopping it and starting it again helps.
 */

/** How long the clock gets to show that it moves. */
const LOOK_MS = 500;

export interface PhoneSpeakers {
  /** Music is starting. Not before: a visitor's microphone stops working
   * while the page says it plays music. */
  hold(): void;
  release(): void;
  dispose(): void;
}

function setAudioSession(type: 'auto' | 'playback'): void {
  if (typeof navigator === 'undefined') return;
  const { audioSession } = navigator as Navigator & {
    audioSession?: { type: string };
  };
  if (audioSession) audioSession.type = type;
}

/** Call it before asking for the microphone, which Safari refuses to a page
 * that says it plays music. */
export function letMicrophoneIn(): void {
  setAudioSession('auto');
}

export function createPhoneSpeakers(context: AudioContext): PhoneSpeakers {
  let held = false;
  let look: ReturnType<typeof setTimeout> | undefined;

  // A refusal means the browser wants a touch first; the next one tries again.
  const resume = () => void context.resume().catch(() => {});
  const check = () => {
    if (context.state === 'closed') return;
    if (context.state !== 'running') {
      resume();
      return;
    }
    const at = context.currentTime;
    clearTimeout(look);
    look = setTimeout(() => {
      if (context.state === 'running' && context.currentTime === at) {
        context.suspend().then(resume, resume);
      }
    }, LOOK_MS);
  };

  const events = ['visibilitychange', 'touchend', 'pointerup'] as const;
  context.addEventListener('statechange', check);
  for (const event of events) document.addEventListener(event, check);

  const release = () => {
    if (held) setAudioSession('auto');
    held = false;
  };

  return {
    hold() {
      held = true;
      setAudioSession('playback');
    },
    release,
    dispose() {
      release();
      clearTimeout(look);
      context.removeEventListener('statechange', check);
      for (const event of events) document.removeEventListener(event, check);
    },
  };
}
