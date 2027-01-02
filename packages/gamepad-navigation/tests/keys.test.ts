import { describe, expect, test } from 'bun:test';
import {
  shouldDispatchEscapeFallback,
  shouldHandleBackKey,
  shouldHandleDirectionalKey,
  shouldHandleEnterLikeKey,
} from '../src/index.ts';

describe('gamepad navigation back fallback guard', () => {
  test('does not redispatch when origin key is Escape', () => {
    expect(shouldDispatchEscapeFallback('Escape')).toBeFalse();
  });

  test('redispatches fallback Escape for non-Escape back keys', () => {
    expect(shouldDispatchEscapeFallback('Backspace')).toBeTrue();
    expect(shouldDispatchEscapeFallback('BrowserBack')).toBeTrue();
    expect(shouldDispatchEscapeFallback('GoBack')).toBeTrue();
  });
});

describe('remote key mapping', () => {
  const keyEvent = (key: string, keyCode = 0) =>
    new window.KeyboardEvent('keydown', { key, keyCode });

  test('recognizes modern and legacy back keys', () => {
    expect(shouldHandleBackKey(keyEvent('Backspace'))).toBeTrue();
    expect(shouldHandleBackKey(keyEvent('BrowserBack'))).toBeTrue();
    expect(shouldHandleBackKey(keyEvent('Back'))).toBeTrue();
    expect(shouldHandleBackKey(keyEvent('Exit'))).toBeTrue();
    expect(shouldHandleBackKey(keyEvent('Unidentified', 10009))).toBeTrue();
    expect(shouldHandleBackKey(keyEvent('Unidentified', 461))).toBeTrue();
  });

  test('recognizes modern and legacy enter/ok keys', () => {
    expect(shouldHandleEnterLikeKey(keyEvent('Enter'))).toBeTrue();
    expect(shouldHandleEnterLikeKey(keyEvent('Spacebar'))).toBeTrue();
    expect(shouldHandleEnterLikeKey(keyEvent('NumpadEnter'))).toBeTrue();
    expect(shouldHandleEnterLikeKey(keyEvent('Select'))).toBeTrue();
    expect(shouldHandleEnterLikeKey(keyEvent('Return'))).toBeTrue();
    expect(shouldHandleEnterLikeKey(keyEvent('Unidentified', 23))).toBeTrue();
    expect(shouldHandleEnterLikeKey(keyEvent('Unidentified', 32))).toBeTrue();
  });

  test('recognizes legacy Tizen arrow key codes on Unidentified events', () => {
    expect(shouldHandleDirectionalKey(keyEvent('Unidentified', 37))).toBeTrue();
    expect(shouldHandleDirectionalKey(keyEvent('Unidentified', 38))).toBeTrue();
    expect(shouldHandleDirectionalKey(keyEvent('Unidentified', 39))).toBeTrue();
    expect(shouldHandleDirectionalKey(keyEvent('Unidentified', 40))).toBeTrue();
    expect(
      shouldHandleDirectionalKey(keyEvent('Unidentified', 99)),
    ).toBeFalse();
  });

  test('ignores unrelated keys', () => {
    expect(shouldHandleBackKey(keyEvent('ArrowLeft'))).toBeFalse();
    expect(shouldHandleEnterLikeKey(keyEvent('ArrowRight'))).toBeFalse();
    expect(shouldHandleEnterLikeKey(keyEvent(' ', 32))).toBeFalse();
  });
});
