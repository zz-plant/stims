import { describe, expect, test } from 'bun:test';
import sharp from 'sharp';
import {
  changedShare,
  pageSlug,
  parseCompareArgs,
} from '../../scripts/ui-compare.ts';

const picture = (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 3, background } })
    .png()
    .toBuffer();

describe('parseCompareArgs', () => {
  test('compares the start page when no page is named', () => {
    expect(parseCompareArgs([]).pages).toEqual(['/']);
  });

  test('takes pages and options in any order', () => {
    expect(
      parseCompareArgs([
        '--',
        '/?tool=settings',
        '--base',
        'HEAD~1',
        '/whats-new/',
        '--output',
        './out',
      ]),
    ).toEqual({
      pages: ['/?tool=settings', '/whats-new/'],
      base: 'HEAD~1',
      output: './out',
    });
  });

  test('refuses a flag without a value and anything it does not know', () => {
    expect(() => parseCompareArgs(['--base'])).toThrow('--base needs a value');
    expect(() => parseCompareArgs(['settings'])).toThrow('Unknown argument');
  });
});

test('pageSlug names a file for each page', () => {
  expect(pageSlug('/')).toBe('start');
  expect(pageSlug('/?tool=settings')).toBe('tool-settings');
  expect(pageSlug('/whats-new/')).toBe('whats-new');
});

describe('changedShare', () => {
  test('is zero for the same picture and one for a different one', async () => {
    const black = await picture(20, 10, '#000000');
    expect(await changedShare(black, black)).toBe(0);
    expect(await changedShare(black, await picture(20, 10, '#ffffff'))).toBe(1);
  });

  test('counts a change of size as fully changed', async () => {
    expect(
      await changedShare(
        await picture(20, 10, '#000000'),
        await picture(20, 12, '#000000'),
      ),
    ).toBe(1);
  });
});
