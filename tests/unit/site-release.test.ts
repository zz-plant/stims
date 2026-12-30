/**
 * Behavioural coverage for scripts/site-release.ts, which deploys production,
 * checks it live and undoes a broken release.
 *
 * Each test runs the actual script against a local site and a stand-in for
 * `bunx wrangler` on PATH, so nothing here can reach Cloudflare or toil.fyi.
 * The stand-in forwards every command to the test's server, which plays both
 * Cloudflare (which version is deployed) and the site (what it serves).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

const ROOT = process.cwd();
const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'stims-site-release-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** `bunx wrangler …`, answered by the test's server. */
const FAKE_BUNX = `#!/usr/bin/env bun
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const res = await fetch(process.env.FAKE_CONTROL + '/__wrangler', {
  method: 'POST',
  body: JSON.stringify(process.argv.slice(3)),
});
const { exitCode, stdout, outputFile } = await res.json();
const { WRANGLER_OUTPUT_FILE_PATH: path, WRANGLER_OUTPUT_FILE_DIRECTORY: dir } =
  process.env;
if (outputFile && (path || dir)) {
  writeFileSync(path || join(dir, 'wrangler-output-named-by-wrangler.json'), outputFile);
}
console.log(stdout ?? '');
process.exit(exitCode ?? 0);
`;

type World = {
  /** Paths that answer 500, given the live version and looks since deploy. */
  isBroken?: (path: string, live: string, looks: number) => boolean;
  /** Whether a 404 under /assets/ may be kept, by version. Default: never. */
  keeps404?: (live: string) => boolean;
  /** The commit the manifest names; defaults to the live version's. */
  manifest?: (live: string) => string;
  onDeploy?: 'fail' | 'site-goes-silent';
  refuseUndo?: boolean;
  /** The directory Wrangler is to report in, as Workers Builds sets it. */
  reportTo?: string;
  /** A newer release lands while this one is being checked. */
  replacedBy?: string;
};

async function release(world: World) {
  const dir = tempDir();
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'dist'));
  writeFileSync(join(dir, 'bin', 'bunx'), FAKE_BUNX);
  chmodSync(join(dir, 'bin', 'bunx'), 0o755);
  writeFileSync(
    join(dir, 'dist', 'deploy-manifest.json'),
    JSON.stringify({ commit: NEW }),
  );

  let live = 'v-old';
  let looks = 0;
  const commands: string[][] = [];

  const answer = (args: string[]) => {
    commands.push(args);
    if (args[0] === 'deployments') {
      return {
        stdout: JSON.stringify({
          versions: [{ version_id: live, percentage: 100 }],
        }),
      };
    }
    if (args[0] === 'deploy') {
      if (world.onDeploy === 'fail') return { exitCode: 1 };
      live = 'v-new';
      if (world.onDeploy === 'site-goes-silent') void site.stop(true);
      return {
        outputFile: `${JSON.stringify({ type: 'deploy', version_id: 'v-new' })}\n`,
      };
    }
    if (args[0] === 'rollback') {
      if (world.refuseUndo) return { exitCode: 1 };
      live = args[1] as string;
      return {};
    }
    return { exitCode: 2 };
  };

  const cloudflare = Bun.serve({
    port: 0,
    fetch: async (req) => Response.json(answer(await req.json())),
  });
  const site = Bun.serve({
    port: 0,
    fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === '/deploy-manifest.json') {
        if (live === 'v-new') looks += 1;
        if (looks === 3 && world.replacedBy) live = world.replacedBy;
        const own = live === 'v-new' ? NEW : OLD;
        return Response.json({ commit: world.manifest?.(live) ?? own });
      }
      if (world.isBroken?.(pathname, live, looks)) {
        return new Response('broken', { status: 500 });
      }
      if (pathname.startsWith('/assets/no-such-file')) {
        return new Response(null, {
          status: 404,
          headers: {
            'cache-control': world.keeps404?.(live)
              ? 'public, max-age=31536000, immutable'
              : 'no-store',
          },
        });
      }
      if (pathname === '/') {
        return new Response(
          '<script type="module" src="/assets/app.js"></script>' +
            '<link rel="stylesheet" href="/assets/app.css" />',
          { headers: { 'content-type': 'text/html' } },
        );
      }
      const type = pathname.endsWith('.js')
        ? 'text/javascript'
        : pathname.endsWith('.css')
          ? 'text/css'
          : 'text/html';
      return new Response('ok', { headers: { 'content-type': type } });
    },
  });
  cleanups.push(() => {
    void cloudflare.stop(true);
    void site.stop(true);
  });

  const { WRANGLER_OUTPUT_FILE_PATH, WRANGLER_OUTPUT_FILE_DIRECTORY, ...env } =
    process.env;
  const child = Bun.spawn(
    [
      process.execPath,
      join(ROOT, 'scripts/site-release.ts'),
      `--site=http://localhost:${site.port}`,
      '--interval-ms=5',
      '--looks=8',
    ],
    {
      cwd: dir,
      env: {
        ...env,
        ...(world.reportTo && {
          WRANGLER_OUTPUT_FILE_DIRECTORY: world.reportTo,
        }),
        PATH: `${join(dir, 'bin')}${delimiter}${process.env.PATH}`,
        FAKE_CONTROL: `http://localhost:${cloudflare.port}`,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return {
    code,
    output: `${stdout}\n${stderr}`,
    live,
    ran: (name: string) => commands.filter(([command]) => command === name),
  };
}

const newVersionBreaks =
  (path: string) =>
  (pathname: string, live: string): boolean =>
    live === 'v-new' && pathname === path;

describe('site-release', () => {
  test('leaves a release that passes its checks in place', async () => {
    const run = await release({});

    expect(run.output).toContain('is live and passed its checks');
    expect(run.code).toBe(0);
    expect(run.live).toBe('v-new');
    expect(run.ran('rollback')).toEqual([]);
  });

  test('lets Wrangler name its report where Workers Builds looks for it', async () => {
    const reports = tempDir();
    const earlier = join(reports, 'wrangler-output-from-the-builder.json');
    writeFileSync(earlier, '{"type":"wrangler-session"}\n');

    const run = await release({ reportTo: reports });

    expect(readdirSync(reports).sort()).toEqual([
      'wrangler-output-from-the-builder.json',
      'wrangler-output-named-by-wrangler.json',
    ]);
    expect(run.output).toContain('as version v-new');
  });

  test('puts the previous version back when a page breaks', async () => {
    const run = await release({ isBroken: newVersionBreaks('/learn/play/') });

    expect(run.output).toContain('was undone');
    expect(run.output).toContain('/learn/play/');
    expect(run.code).toBe(1);
    expect(run.live).toBe('v-old');
    expect(run.ran('rollback')).toHaveLength(1);
  });

  test('undoes a release whose home page answers but has no bundle', async () => {
    const run = await release({ isBroken: newVersionBreaks('/assets/app.js') });

    expect(run.output).toContain('/assets/app.js');
    expect(run.code).toBe(1);
    expect(run.live).toBe('v-old');
  });

  test('undoes a release that lets browsers keep a missing file', async () => {
    const run = await release({ keeps404: (live) => live === 'v-new' });

    expect(run.output).toContain('it needs no-store');
    expect(run.code).toBe(1);
    expect(run.live).toBe('v-old');
  });

  test('does not blame the release for a page that was already broken', async () => {
    const run = await release({ isBroken: (path) => path === '/author/geiss' });

    expect(run.output).toContain('already failing, so not judged');
    expect(run.code).toBe(0);
    expect(run.live).toBe('v-new');
  });

  test('rides out a short run of errors', async () => {
    const run = await release({
      isBroken: (path, live, looks) =>
        live === 'v-new' && looks <= 2 && path === '/og/milkdrop.png',
    });

    expect(run.code).toBe(0);
    expect(run.live).toBe('v-new');
    expect(run.ran('rollback')).toEqual([]);
  });

  test('fails without an undo while the edge still serves the old commit', async () => {
    const run = await release({ manifest: () => OLD });

    expect(run.output).toContain('could not be confirmed');
    expect(run.code).toBe(1);
    expect(run.live).toBe('v-new');
    expect(run.ran('rollback')).toEqual([]);
  });

  test('fails without an undo when no request gets an answer', async () => {
    const run = await release({ onDeploy: 'site-goes-silent' });

    expect(run.output).toContain('could not be confirmed');
    expect(run.code).toBe(1);
    expect(run.live).toBe('v-new');
    expect(run.ran('rollback')).toEqual([]);
  });

  test('leaves a newer release alone', async () => {
    const run = await release({
      isBroken: (path, live) => live !== 'v-old' && path === '/',
      manifest: (live) => (live === 'v-newer' ? 'c'.repeat(40) : NEW),
      replacedBy: 'v-newer',
    });

    expect(run.output).toContain('v-newer has replaced');
    expect(run.live).toBe('v-newer');
    expect(run.ran('rollback')).toEqual([]);
  });

  test('stops when wrangler cannot deploy', async () => {
    const run = await release({ onDeploy: 'fail' });

    expect(run.output).toContain('could not deploy');
    expect(run.code).toBe(1);
    expect(run.live).toBe('v-old');
    expect(run.ran('rollback')).toEqual([]);
  });

  test('says so when the undo is refused', async () => {
    const run = await release({
      isBroken: newVersionBreaks('/'),
      refuseUndo: true,
    });

    expect(run.output).toContain('STILL LIVE');
    expect(run.code).toBe(1);
    expect(run.live).toBe('v-new');
  });
});

describe('site:deploy', () => {
  /** Runs the real site:deploy chain with its three steps stubbed. */
  function deployWithTests(testsPass: boolean): string[] {
    const { scripts } = JSON.parse(
      readFileSync(join(ROOT, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    const dir = tempDir();
    mkdirSync(join(dir, 'scripts'));
    for (const step of ['build-site.mjs', 'site-release.ts']) {
      writeFileSync(
        join(dir, 'scripts', step),
        `require('node:fs').writeFileSync('ran-${step}', '');`,
      );
    }
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        scripts: { ...scripts, 'test:fast': testsPass ? 'true' : 'false' },
      }),
    );
    Bun.spawnSync([process.execPath, 'run', 'deploy'], {
      cwd: dir,
      stdout: 'ignore',
      stderr: 'ignore',
    });
    return ['build-site.mjs', 'site-release.ts'].filter((step) =>
      existsSync(join(dir, `ran-${step}`)),
    );
  }

  test('releases nothing when a test fails', () => {
    expect(deployWithTests(false)).toEqual([]);
  });

  test('builds and releases when the tests pass', () => {
    expect(deployWithTests(true)).toEqual([
      'build-site.mjs',
      'site-release.ts',
    ]);
  });
});
