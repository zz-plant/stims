/**
 * The macOS side of the daily check: is now a good moment (plugged in,
 * nobody using it, nothing playing), and the launchd job that asks every
 * half hour. The parsing is separate from the commands so it is testable
 * without a Mac.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';

export const JOB_LABEL = 'fyi.toil.daily-check';
/** launchd starts a missed interval once on wake, so sleep costs nothing. */
const CHECK_EVERY_SECONDS = 30 * 60;
/** Start only after this long without a key press or pointer move. */
export const IDLE_BEFORE_START_MS = 3 * 60_000;
/** While running, input this recent means somebody is back. */
export const BACK_AT_THE_MAC_MS = 10_000;

export interface MacMoment {
  pluggedIn: boolean;
  /** Time since the last key press or pointer move; null if unreadable. */
  idleMs: number | null;
  /** A film, a call or a presentation is keeping the display on. */
  displayHeldOn: boolean;
}

export function parseMoment(output: {
  battery: string;
  input: string;
  assertions: string;
}): MacMoment {
  const idle = output.input.match(/"HIDIdleTime"\s*=\s*(\d+)/)?.[1];
  return {
    pluggedIn: /drawing from 'AC Power'/.test(output.battery),
    // Reported in nanoseconds.
    idleMs: idle ? Number(idle) / 1e6 : null,
    displayHeldOn: /PreventUserIdleDisplaySleep\s+[1-9]/.test(
      output.assertions,
    ),
  };
}

function read(command: string[]): string {
  const { stdout } = Bun.spawnSync(command, {
    stderr: 'ignore',
    timeout: 5000,
  });
  return stdout.toString();
}

export function readMoment(): MacMoment {
  return parseMoment({
    battery: read(['/usr/bin/pmset', '-g', 'batt']),
    input: read(['/usr/sbin/ioreg', '-c', 'IOHIDSystem']),
    assertions: read(['/usr/bin/pmset', '-g', 'assertions']),
  });
}

/** Why a scheduled start should wait, or null to go ahead. */
export function reasonToWait(moment: MacMoment): string | null {
  if (!moment.pluggedIn) return 'running on battery';
  // Unreadable counts as in use, the side that disturbs nobody.
  if (moment.idleMs === null) return 'cannot tell whether the Mac is in use';
  if (moment.idleMs < IDLE_BEFORE_START_MS) return 'the Mac is in use';
  if (moment.displayHeldOn) return 'something is keeping the display on';
  return null;
}

/** Whether anybody touched the Mac in the last `ms`. */
export function touchedWithin(ms: number): boolean {
  const { idleMs } = readMoment();
  return idleMs === null || idleMs < ms;
}

/** Keeps the Mac from idling to sleep until this process ends. */
export function stayAwake(): void {
  Bun.spawn(['/usr/bin/caffeinate', '-i', '-w', String(process.pid)], {
    stdio: ['ignore', 'ignore', 'ignore'],
  }).unref();
}

const xml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function renderJob(options: {
  bun: string;
  script: string;
  log: string;
  path: string;
}): string {
  const strings = (values: string[]) =>
    values.map((v) => `    <string>${xml(v)}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${JOB_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${strings([options.bun, 'run', options.script, 'scheduled'])}
  </array>
  <key>StartInterval</key>
  <integer>${CHECK_EVERY_SECONDS}</integer>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xml(options.path)}</string>
  </dict>
  <key>StandardOutPath</key>
  <string>${xml(options.log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(options.log)}</string>
</dict>
</plist>
`;
}

const jobFile = () =>
  join(homedir(), 'Library', 'LaunchAgents', `${JOB_LABEL}.plist`);
const domain = () => `gui/${userInfo().uid}`;

export function jobIsOn(): boolean {
  return (
    Bun.spawnSync(['/bin/launchctl', 'print', `${domain()}/${JOB_LABEL}`], {
      stdout: 'ignore',
      stderr: 'ignore',
    }).exitCode === 0
  );
}

export function turnJobOff(): void {
  Bun.spawnSync(['/bin/launchctl', 'bootout', `${domain()}/${JOB_LABEL}`], {
    stdout: 'ignore',
    stderr: 'ignore',
  });
  rmSync(jobFile(), { force: true });
}

export function turnJobOn(options: { script: string; log: string }): void {
  turnJobOff();
  const gh = Bun.which('gh');
  // launchd gives a job almost no PATH; it needs bun and gh by name.
  const path = [
    dirname(process.execPath),
    ...(gh ? [dirname(gh)] : []),
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ].join(':');
  mkdirSync(dirname(jobFile()), { recursive: true });
  writeFileSync(
    jobFile(),
    renderJob({ bun: process.execPath, path, ...options }),
  );
  const { exitCode, stderr } = Bun.spawnSync([
    '/bin/launchctl',
    'bootstrap',
    domain(),
    jobFile(),
  ]);
  if (exitCode !== 0) {
    rmSync(jobFile(), { force: true });
    throw new Error(`launchctl would not start the job: ${stderr.toString()}`);
  }
}
