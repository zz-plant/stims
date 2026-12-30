import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  createPhoneSpeakers,
  letMicrophoneIn,
  type PhoneSpeakers,
} from '../../src/js/frontend/stage-link/phone-speakers.ts';

/** An audio context as a phone runs one: it can be taken away, and its clock
 * can stand still while it says it runs. */
class PhoneContext {
  state = 'running';
  stuck = false;
  calls: string[] = [];
  private clock = 0;
  private listeners = new Set<() => void>();

  addEventListener(_: string, listener: () => void) {
    this.listeners.add(listener);
  }
  removeEventListener(_: string, listener: () => void) {
    this.listeners.delete(listener);
  }

  get currentTime() {
    if (this.state === 'running' && !this.stuck) this.clock += 0.1;
    return this.clock;
  }
  async resume() {
    this.calls.push('resume');
    this.state = 'running';
  }
  async suspend() {
    this.calls.push('suspend');
    this.state = 'suspended';
    this.stuck = false;
  }
  taken() {
    this.state = 'interrupted';
    for (const listener of this.listeners) listener();
  }
}

const nav = globalThis.navigator as unknown as Record<string, unknown>;
const until = async (done: () => boolean) => {
  while (!done()) await new Promise((next) => setTimeout(next, 10));
};
let context: PhoneContext;
let speakers: PhoneSpeakers;
let session: { type: string };

beforeEach(() => {
  session = { type: 'auto' };
  Object.defineProperty(nav, 'audioSession', {
    configurable: true,
    value: session,
  });
  context = new PhoneContext();
  speakers = createPhoneSpeakers(context as unknown as AudioContext);
});
afterEach(() => {
  speakers.dispose();
  delete nav.audioSession;
});

describe("an AI's music on a phone", () => {
  test('plays past the silent switch only while there is music', () => {
    expect(session.type).toBe('auto');
    speakers.hold();
    expect(session.type).toBe('playback');
    speakers.release();
    expect(session.type).toBe('auto');
  });

  test('makes way for the microphone, and comes back with the next notes', () => {
    speakers.hold();
    letMicrophoneIn();
    expect(session.type).toBe('auto');
    speakers.hold();
    expect(session.type).toBe('playback');
  });

  test('goes on after a call, or at the lift of the next touch', () => {
    context.taken();
    expect(context.calls).toEqual(['resume']);
    context.state = 'interrupted';
    document.dispatchEvent(new Event('touchend'));
    expect(context.calls).toEqual(['resume', 'resume']);
  });

  test('restarts a clock that stands still', async () => {
    context.stuck = true;
    document.dispatchEvent(new Event('visibilitychange'));
    await until(() => context.calls.length === 2);
    expect(context.calls).toEqual(['suspend', 'resume']);
  });

  test('leaves the page alone once it is gone', () => {
    speakers.hold();
    speakers.dispose();
    expect(session.type).toBe('auto');
    context.taken();
    expect(context.calls).toEqual([]);
  });
});
