import { describe, expect, test } from 'bun:test';
import {
  isFiniteNumber,
  isPlainObject,
  isTextWithin,
  unknownKeys,
} from '../../src/js/core/validation.ts';

describe('shared validation helpers', () => {
  test('isPlainObject accepts only plain objects', () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject({ a: 1 })).toBe(true);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject(new Date())).toBe(false);
  });

  test('isFiniteNumber rejects NaN and Infinity', () => {
    expect(isFiniteNumber(1.5)).toBe(true);
    expect(isFiniteNumber(Number.NaN)).toBe(false);
    expect(isFiniteNumber(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isFiniteNumber('1')).toBe(false);
  });

  test('isTextWithin requires non-empty text within the code-point bound', () => {
    expect(isTextWithin('ok', 2)).toBe(true);
    expect(isTextWithin('   ', 10)).toBe(false);
    expect(isTextWithin('abc', 2)).toBe(false);
    expect(isTextWithin('😀😀', 2)).toBe(true);
  });

  test('unknownKeys returns disallowed keys in object order', () => {
    expect(unknownKeys({ a: 1, b: 2, c: 3 }, ['b'])).toEqual(['a', 'c']);
  });
});
