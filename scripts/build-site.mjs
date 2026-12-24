#!/usr/bin/env node
/**
 * Builds the deployable site by compiling the Vite app and Cloudflare Worker
 * concurrently, then assembling their outputs under dist/.
 *
 * Last, it writes dist/deploy-manifest.json, the commit the deploy serves
 * (scripts/write-deploy-manifest.ts).
 */

import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const workerOutputDir = await mkdtemp(
  path.join(tmpdir(), 'stims-site-worker-'),
);

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? rootDir,
      env: process.env,
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `${command} ${args.join(' ')} failed${
            signal ? ` with signal ${signal}` : ` with exit code ${code}`
          }`,
        ),
      );
    });
  });
}

try {
  // The Pages functions bundle resolves workspace packages by their default
  // export condition, which points at each package's built dist/ — while the
  // Vite app imports package source through the "stims-source" condition and
  // never needs it. Build flash-guard before the functions bundle, while
  // running the Vite app build concurrently from the start.
  const buildResults = await Promise.allSettled([
    run('bun', ['run', 'build']),
    run('bun', ['run', 'build'], {
      cwd: path.join(rootDir, 'packages', 'flash-guard'),
    }).then(() =>
      run('bunx', [
        'wrangler',
        'pages',
        'functions',
        'build',
        `--outdir=${workerOutputDir}`,
      ]),
    ),
  ]);
  const failedBuild = buildResults.find(
    (result) => result.status === 'rejected',
  );
  if (failedBuild?.status === 'rejected') {
    throw failedBuild.reason;
  }

  // /player/: the canvas player other sites draw presets with, at this commit.
  await run('bun', ['run', 'build:canvas-player']);

  await mkdir(path.join(distDir, '_worker.js'), { recursive: true });
  await cp(workerOutputDir, path.join(distDir, '_worker.js'), {
    recursive: true,
  });
  await writeFile(
    path.join(distDir, '.assetsignore'),
    '_worker.js\n.vite\nmilkdrop-presets/previews\n',
  );
  await rm(path.join(distDir, 'milkdrop-presets', 'previews'), {
    recursive: true,
    force: true,
  });
  // Last, once dist/ is complete: /deploy-manifest.json names the commit
  // this build serves, and a bad commit fails the build here.
  await run('bun', ['run', 'scripts/write-deploy-manifest.ts']);
} finally {
  await rm(workerOutputDir, { recursive: true, force: true });
}
