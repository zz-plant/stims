import { afterEach, describe, expect, test } from 'bun:test';
import { onRequest } from '../../functions/milkdrop-presets/previews/[[path]].ts';

// PresetArtwork asks for `/milkdrop-presets/previews/<id>.png` and shows "no
// preview" on anything but a picture, so a miss has to stay a 404 and a
// preset that only has a bundled thumbnail has to come back as an image.

const originalCaches = (globalThis as { caches?: unknown }).caches;

afterEach(() => {
  (globalThis as { caches?: unknown }).caches = originalCaches;
});

function request(id: string, bucket: string[], thumbs: string[]) {
  (globalThis as { caches?: unknown }).caches = undefined;
  const asked: string[] = [];
  return {
    asked,
    response: onRequest({
      request: new Request(
        `https://toil.fyi/milkdrop-presets/previews/${id}.png`,
      ),
      params: { path: [`${id}.png`] },
      env: {
        STATIC_R2: {
          get: async (key: string) =>
            bucket.includes(key)
              ? {
                  body: new Response('png').body as ReadableStream,
                  httpEtag: '"1"',
                }
              : null,
        },
        ASSETS: {
          fetch: async (input: Request) => {
            const { pathname } = new URL(input.url);
            asked.push(pathname);
            return thumbs.includes(pathname)
              ? new Response('webp', {
                  headers: { 'Content-Type': 'image/webp' },
                })
              : new Response('<html>not found</html>', {
                  status: 404,
                  headers: { 'Content-Type': 'text/html' },
                });
          },
        },
      },
    }),
  };
}

describe('preset previews', () => {
  test('a PNG in the bucket is served without asking the bundle', async () => {
    const { response, asked } = request(
      'orb-windmill',
      ['milkdrop-presets/previews/orb-windmill.png'],
      ['/milkdrop-presets/thumbs/orb-windmill.webp'],
    );
    expect(await (await response).text()).toBe('png');
    expect(asked).toEqual([]);
  });

  test('a preset with only a bundled thumbnail gets that', async () => {
    const { response } = request(
      'orb-windmill',
      [],
      ['/milkdrop-presets/thumbs/orb-windmill.webp'],
    );
    const answer = await response;
    expect(answer.status).toBe(200);
    expect(answer.headers.get('Content-Type')).toBe('image/webp');
    // A PNG synced to the bucket later has to take over within a day.
    expect(answer.headers.get('Cache-Control')).not.toContain('immutable');
  });

  test('neither one is a 404, not the site’s HTML page', async () => {
    const answer = await request('no-such-preset', [], []).response;
    expect(answer.status).toBe(404);
    expect(answer.headers.get('Content-Type') ?? '').not.toContain('html');
  });
});
