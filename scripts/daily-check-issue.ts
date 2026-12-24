/**
 * The one GitHub issue the daily Mac check keeps: opened when there is a
 * confirmed problem, edited when the list changes, closed when everything on
 * it passes again. The repository is public, so the text is built only from
 * catalog names, measurements, the Stims version and the graphics card.
 *
 * Posts with the `gh` command line tool, as whoever is signed in to it.
 */
import { createHash } from 'node:crypto';
import {
  type DailyState,
  dismissIssue,
  type Problem,
  type ProblemKind,
} from './daily-check-state.ts';

const REPO = 'zz-plant/stims';
/** GitHub refuses bodies over 65,536 characters. */
const MAX_LISTED = 200;

const SECTIONS: ReadonlyArray<{
  kind: ProblemKind;
  heading: string;
  /** For the title, after the count. */
  short: string;
}> = [
  {
    kind: 'cannot-draw',
    heading: 'WebGPU draws nothing at all',
    short: 'WebGPU draws nothing',
  },
  { kind: 'freeze', heading: 'Switching presets freezes', short: 'freeze' },
  { kind: 'slow', heading: 'Slower to draw', short: 'slower' },
  { kind: 'went-blank', heading: 'Stopped drawing', short: 'stopped drawing' },
  { kind: 'blank-webgpu', heading: 'Blank on WebGPU', short: 'blank' },
  { kind: 'no-load', heading: 'Never finish loading', short: 'not loading' },
  {
    kind: 'flash',
    heading: 'Flash although the catalog calls them calm',
    short: 'flashing',
  },
];

export interface IssueText {
  title: string;
  body: string;
}

/** Keeps a graphics card name to the characters one is made of. */
export function safeGpuName(name: string): string {
  return name.replace(/[^\w .,()+-]/g, '').slice(0, 80) || 'unknown';
}

export function renderIssue(
  problems: readonly Problem[],
  gpu: string,
): IssueText {
  const counts: string[] = [];
  const sections: string[] = [];
  for (const { kind, heading, short } of SECTIONS) {
    const found = problems
      .filter((problem) => problem.kind === kind)
      .sort((a, b) => a.subject.localeCompare(b.subject));
    if (found.length === 0) continue;
    counts.push(kind === 'cannot-draw' ? short : `${found.length} ${short}`);
    const isPreset = !['cannot-draw', 'freeze'].includes(kind);
    const lines = found.slice(0, MAX_LISTED).map((problem) => {
      const name = isPreset
        ? `[${problem.subject}](https://toil.fyi/?preset=${encodeURIComponent(problem.subject)}): `
        : '';
      return `- ${name}${problem.detail} (since ${problem.since}, Stims ${problem.commit.slice(0, 8)})`;
    });
    if (found.length > MAX_LISTED) {
      lines.push(`- and ${found.length - MAX_LISTED} more`);
    }
    sections.push(`## ${heading}\n\n${lines.join('\n')}`);
  }
  const ids = problems
    .filter((p) =>
      ['went-blank', 'blank-webgpu', 'no-load', 'flash'].includes(p.kind),
    )
    .map((p) => p.subject);
  const repeat = ids.length
    ? `\n\nTo test these again: \`bun run daily-check run --ids=${ids.slice(0, 5).join(',')}\``
    : '';
  return {
    title: `Daily Mac check: ${counts.join(', ')}`,
    body: `${sections.join('\n\n')}

---

Graphics card: ${safeGpuName(gpu)}. Each preset failed on two different days, and each slowdown lasted three.${repeat}

This issue is written by the daily check ([docs/DAILY_CHECK.md](https://github.com/${REPO}/blob/main/docs/DAILY_CHECK.md)), which edits it when the list changes and closes it when everything passes. Closing it by hand means "known, stop reporting these".
`,
  };
}

/** Runs `gh` with these arguments and this standard input; throws if it fails. */
export type RunGh = (args: string[], input?: string) => Promise<string>;

export function ghRunner(command = 'gh'): RunGh {
  return async (args, input) => {
    const child = Bun.spawn([command, ...args], {
      stdin: input === undefined ? 'ignore' : new Blob([input]),
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 20_000,
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0) {
      throw new Error(`gh ${args[0]} ${args[1]} failed: ${err.trim()}`);
    }
    return out.trim();
  };
}

/**
 * Brings GitHub in line with the state, and says what it did. A failure
 * throws with the state unchanged past that point, so the next run tries
 * again.
 */
export async function syncIssue(
  state: DailyState,
  { gh, gpu, day }: { gh: RunGh; gpu: string; day: string },
): Promise<string> {
  if (state.issue) {
    const view = await gh([
      'issue',
      'view',
      String(state.issue.number),
      '--repo',
      REPO,
      '--json',
      'state',
      '--jq',
      '.state',
    ]);
    if (view === 'CLOSED') dismissIssue(state, day);
  }
  const keys = Object.keys(state.problems).sort();
  if (keys.length === 0) {
    if (!state.issue) return 'nothing to report';
    const { number } = state.issue;
    await gh([
      'issue',
      'close',
      String(number),
      '--repo',
      REPO,
      '--comment',
      'Everything listed here now passes, so the daily check closed this.',
    ]);
    state.issue = null;
    return `closed issue #${number}: everything passes`;
  }
  const text = renderIssue(Object.values(state.problems), gpu);
  const bodyHash = createHash('sha256')
    .update(`${text.title}\n${text.body}`)
    .digest('hex');
  if (state.issue) {
    const { number } = state.issue;
    if (state.issue.bodyHash === bodyHash) return `issue #${number} is current`;
    await gh(
      [
        'issue',
        'edit',
        String(number),
        '--repo',
        REPO,
        '--title',
        text.title,
        '--body-file',
        '-',
      ],
      text.body,
    );
    state.issue = { number, keys, bodyHash };
    return `updated issue #${number}`;
  }
  const url = await gh(
    [
      'issue',
      'create',
      '--repo',
      REPO,
      '--title',
      text.title,
      '--body-file',
      '-',
    ],
    text.body,
  );
  const number = Number(url.match(/\/issues\/(\d+)/)?.[1]);
  if (!number) throw new Error(`gh issue create gave no issue number: ${url}`);
  state.issue = { number, keys, bodyHash };
  return `opened issue #${number}`;
}
