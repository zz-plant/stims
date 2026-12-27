import { readStored } from './state/browser-storage.ts';

const DEBUG_KEY = 'stims:debug';

function isDebugEnabled(): boolean {
  return readStored(DEBUG_KEY) === 'true';
}

export function createLogger(namespace: string) {
  const enabled = isDebugEnabled();
  const writeLog = console.log.bind(console);

  function log(...args: unknown[]) {
    if (enabled) {
      writeLog(`[${namespace}]`, ...args);
    }
  }

  function warn(...args: unknown[]) {
    console.warn(`[${namespace}]`, ...args);
  }

  function error(...args: unknown[]) {
    console.error(`[${namespace}]`, ...args);
  }

  function info(...args: unknown[]) {
    console.info(`[${namespace}]`, ...args);
  }

  return { log, warn, error, info };
}
