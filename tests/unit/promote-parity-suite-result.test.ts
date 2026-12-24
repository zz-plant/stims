/** A suite report can be promoted from any checkout, but only for its own reference. */
import { expect, test } from 'bun:test';
import { isSameReference } from '../../scripts/promote-parity-suite-result.ts';

const reference = (root: string) => ({
  imagePath: `${root}/projectm-reference/250-wavecode.png`,
  imageSha256: 'image',
  metadataPath: `${root}/projectm-reference/250-wavecode.meta.json`,
  metadataSha256: 'metadata',
});
const here = reference('/home/agent/stims');

test('a report measured in another checkout still counts', () => {
  expect(isSameReference(reference('/Users/someone/stims'), here)).toBe(true);
});

test.each([
  ['image', { imageSha256: 'other' }],
  ['metadata', { metadataSha256: 'other' }],
  ['preset', { imagePath: '/x/300-beatdetect.png' }],
])('a different %s does not', (_name, change) => {
  expect(isSameReference({ ...here, ...change }, here)).toBe(false);
});

test('a report without a reference does not', () => {
  expect(isSameReference(undefined, here)).toBe(false);
});
