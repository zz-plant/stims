const r = Bun.spawnSync(['bunx', 'wrangler', 'versions', 'upload', '--config', 'wrangler.site.jsonc'], { env: { ...process.env, WRANGLER_OUTPUT_FILE_DIRECTORY: process.env.WRANGLER_OUTPUT_FILE_DIRECTORY as string, WRANGLER_OUTPUT_FILE_PATH: '' }, stdout: 'pipe', stderr: 'inherit' });
process.stdout.write(r.stdout);
process.exit(r.exitCode);
