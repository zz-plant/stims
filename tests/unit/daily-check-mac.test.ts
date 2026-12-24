import { describe, expect, test } from 'bun:test';
import {
  parseMoment,
  reasonToWait,
  renderJob,
} from '../../scripts/daily-check-mac.ts';

const quiet = {
  battery: "Now drawing from 'AC Power'\n -InternalBattery-0\t100%; charged",
  input: '    | |   "HIDIdleTime" = 900000000000\n',
  assertions:
    '   PreventUserIdleDisplaySleep    0\n   PreventUserIdleSystemSleep     1\n',
};
const wait = (over: Partial<typeof quiet>) =>
  reasonToWait(parseMoment({ ...quiet, ...over }));

describe('choosing a moment', () => {
  test('goes ahead when plugged in and left alone', () => {
    expect(wait({})).toBeNull();
  });

  test('waits on battery', () => {
    expect(wait({ battery: "Now drawing from 'Battery Power'" })).toBe(
      'running on battery',
    );
  });

  test('waits while the Mac is used, or when it cannot tell', () => {
    expect(wait({ input: '"HIDIdleTime" = 5000000000' })).toBe(
      'the Mac is in use',
    );
    expect(wait({ input: '' })).toBe('cannot tell whether the Mac is in use');
  });

  test('waits while a film or a call keeps the display on', () => {
    expect(wait({ assertions: '   PreventUserIdleDisplaySleep    1\n' })).toBe(
      'something is keeping the display on',
    );
  });
});

test('the job file survives folder names that XML would trip on', () => {
  const job = renderJob({
    bun: '/opt/bun',
    script: '/Users/a & b/<x>/daily-check.ts',
    log: '/tmp/log',
    path: '/opt:/usr/bin',
  });
  const parsed = new DOMParser().parseFromString(job, 'text/xml');
  const strings = [...parsed.querySelectorAll('array > string')].map(
    (node) => node.textContent,
  );
  expect(strings).toEqual([
    '/opt/bun',
    'run',
    '/Users/a & b/<x>/daily-check.ts',
    'scheduled',
  ]);
});
