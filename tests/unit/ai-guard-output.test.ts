import { describe, expect, test } from 'bun:test';
import { extractMilkSource } from '../../functions/api/_ai-guard.ts';
import { json, jsonNoStore } from '../../functions/api/_http.ts';
import { onRequest as decide } from '../../functions/api/decide.ts';

describe('extractMilkSource', () => {
  test('strips reasoning blocks and markdown fences', () => {
    expect(
      extractMilkSource(
        '<think>hidden</think>```milk\n[preset00]\nfDecay=0.9\n```',
      ),
    ).toBe('[preset00]\nfDecay=0.9');
  });

  test('drops prose before an existing header and normalizes the marker', () => {
    expect(
      extractMilkSource('Here is your preset:\n[preset00] fDecay=0.9'),
    ).toBe('[preset00]\nfDecay=0.9');
  });

  test('adds a header when missing, unless the caller opts out', () => {
    expect(extractMilkSource('fDecay=0.9')).toBe('[preset00]\nfDecay=0.9');
    expect(
      extractMilkSource('fDecay=0.9', { addHeaderWhenMissing: false }),
    ).toBe('fDecay=0.9');
  });

  test('handles empty output and a bare header', () => {
    expect(extractMilkSource('   \n')).toBe('');
    expect(extractMilkSource('[preset00]\n')).toBe('[preset00]');
  });
});

describe('shared API JSON responses', () => {
  test('json sets CORS and content type and merges extra headers', async () => {
    const response = json({ ok: true }, 201, { 'Retry-After': '60' });
    expect(response.status).toBe(201);
    expect(response.headers.get('Content-Type')).toBe('application/json');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(response.headers.get('Retry-After')).toBe('60');
    expect(await response.json()).toEqual({ ok: true });
  });

  test('jsonNoStore adds Cache-Control: no-store', () => {
    const response = jsonNoStore({ error: 'nope' }, 405);
    expect(response.status).toBe(405);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });

  test('decide uses the shared JSON response headers on errors', async () => {
    const response = await decide({
      request: new Request('https://toil.fyi/api/decide', { method: 'GET' }),
      env: {},
    });
    expect(response.status).toBe(405);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });
});
