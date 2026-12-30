/**
 * Which requests reach the site Worker (`run_worker_first` in
 * wrangler.site.jsonc). The two ways to get it wrong are both quiet: a page
 * left off the list is served without what the Worker adds to it, and
 * /assets/ on the list, or excluded from it, costs a Worker request for every
 * file or brings back the 404 browsers keep for a year.
 */
import { expect, test } from 'bun:test';
import { Glob } from 'bun';

type Assets = { not_found_handling: string; run_worker_first: string[] };

const { assets } = Bun.JSONC.parse(
  await Bun.file('wrangler.site.jsonc').text(),
) as { assets: Assets };

const matches = (rule: string, path: string) =>
  rule.endsWith('*') ? path.startsWith(rule.slice(0, -1)) : rule === path;

const workerFirst = (path: string) =>
  assets.run_worker_first.some((rule) => matches(rule, path));

test('a hashed file skips the Worker, and a missing one falls through to it', () => {
  expect(workerFirst('/assets/app-12345678.js')).toBe(false);
  // An exclusion or "404-page" would let the asset layer answer the missing
  // file itself, with public/_headers' year of caching.
  expect(assets.run_worker_first.filter((rule) => rule[0] === '!')).toEqual([]);
  expect(assets.not_found_handling).toBe('none');
});

test('every HTML page goes through the Worker, except the preset index', async () => {
  const pages = [
    // The build's own inputs (vite.config.js).
    '/',
    '/performance/',
    '/selfcheck/',
    ...[...new Glob('**/*.html').scanSync('public')].map((file) =>
      `/${file}`.replace(/index\.html$/, ''),
    ),
  ];

  expect(pages.length).toBeGreaterThan(10);
  expect(pages.filter((page) => !workerFirst(page))).toEqual(['/presets/']);
});
