import type { Camera } from 'three';
import {
  type AudioHandle,
  acquireAudioHandle,
} from './services/audio-service.ts';

export function createToyAudioSession({ camera }: { camera: Camera }) {
  let audioHandle: AudioHandle | null = null;
  /** The latest start or stop. An older start that finishes late is closed. */
  let turn = 0;

  const dispose = () => {
    turn += 1;
    const handle = audioHandle;
    audioHandle = null;
    handle?.release();
  };

  return {
    getHandle: () => audioHandle,
    async initAudio(
      options: Omit<Parameters<typeof acquireAudioHandle>[0], 'camera'> = {},
    ) {
      dispose();
      const started = turn;
      const handle = await acquireAudioHandle({ ...options, camera });
      if (started !== turn) {
        handle.release();
        throw new Error('This sound source was replaced before it started.');
      }
      audioHandle = handle;
      return handle;
    },
    dispose,
  };
}
