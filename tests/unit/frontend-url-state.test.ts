import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'fflate';
import {
  buildCanonicalUrl,
  buildPresetCodeHash,
  buildRemixShareUrl,
  buildSceneConfigShareUrl,
  buildSessionRouteSearch,
  decodePresetCodeFromHash,
  MAX_REMIX_URL_LENGTH,
  normalizeCollectionTag,
  parsePlainSearch,
  readSessionRouteState,
  stringifyPlainSearch,
} from '../../src/js/frontend/url-state.ts';

/** Pseudo-varied digits deflate cannot fold away — a payload the compressed
 * encoding genuinely cannot fit needs incompressible bulk, not 'yyyy…'. */
function incompressibleDraft(lines: number): string {
  const filler: string[] = [];
  for (let index = 0; index < lines; index += 1) {
    filler.push(
      `// ${index} ${(index * 7919) % 99_991} ${(index * 10_007) % 99_989}`,
    );
  }
  return `[preset00]\nzoom=1.02\nwarp=0.9\n${filler.join('\n')}\n`;
}

describe('frontend url state', () => {
  test('reads legacy query params into canonical session state', () => {
    const state = readSessionRouteState(
      'https://toil.fyi/milkdrop/?experience=milkdrop&panel=looks&collection=cream-of-the-crop&audio=sample&preset=signal-bloom&agent=true',
    );

    expect(state).toEqual({
      presetId: 'signal-bloom',
      collectionTag: 'collection:cream-of-the-crop',
      panel: 'browse',
      audioSource: 'demo',
      agentMode: true,
      previewMode: false,
      hideOverlays: false,
      invalidExperienceSlug: null,
      invalidPanel: null,
      youtubeVideoId: null,
      youtubeStartSeconds: null,
      sharedSet: null,
      visualDriver: null,
      sceneConfig: null,
    });
  });

  test('round-trips the driver of a session without sound', () => {
    const state = readSessionRouteState('https://toil.fyi/?driver=touch');
    expect(state.visualDriver).toBe('touch');
    expect(buildSessionRouteSearch(state, {}).driver).toBe('touch');
    expect(
      buildSessionRouteSearch(
        { ...state, visualDriver: null },
        { driver: 'touch' },
      ).driver,
    ).toBeUndefined();
  });

  test('round-trips an experience configuration link', () => {
    const state = readSessionRouteState(
      'https://toil.fyi/?preset=stims-living-geometry&driver=autonomous&config=x1~abc_DEF-123',
    );
    expect(state.sceneConfig).toBe('x1~abc_DEF-123');
    expect(buildSessionRouteSearch(state, {}).config).toBe('x1~abc_DEF-123');
    // Leaving the session drops it from the address.
    expect(
      buildSessionRouteSearch({ ...state, sceneConfig: null }, {}).config,
    ).toBeUndefined();
  });

  test('a malformed or oversized configuration parameter is dropped', () => {
    for (const config of [
      'x1~<script>',
      'x1~has space',
      `x1~${'a'.repeat(6001)}`,
      '',
    ]) {
      const url = new URL('https://toil.fyi/');
      url.searchParams.set('config', config);
      expect(readSessionRouteState(url.toString()).sceneConfig).toBeNull();
    }
  });

  test('existing links are unchanged by the configuration parameter', () => {
    for (const href of [
      'https://toil.fyi/?preset=signal-bloom&audio=demo',
      'https://toil.fyi/?driver=still&seed=4',
      'https://toil.fyi/?set=s1~testpayload&brightness=0.6',
    ]) {
      const search = parsePlainSearch(new URL(href).search);
      const rebuilt = buildSessionRouteSearch(
        readSessionRouteState(href),
        search,
      );
      // Same parameters and values; the route keys are written in their
      // own order, as before.
      expect(rebuilt).toEqual(search);
    }
  });

  test('a configuration share link carries only the scene, driver and configuration', () => {
    const url = new URL(
      buildSceneConfigShareUrl(
        'https://toil.fyi/editor?brightness=0.4&motion=0.2&reduceFlashing=1&sync=room-1&yt=dQw4w9WgXcQ&seed=9#code=abc',
        {
          presetId: 'stims-living-geometry',
          driver: 'touch',
          token: 'x1~abc',
        },
      ),
    );
    expect(url.pathname).toBe('/');
    expect(url.hash).toBe('');
    expect([...url.searchParams.keys()].sort()).toEqual([
      'config',
      'driver',
      'preset',
    ]);
    expect(url.searchParams.get('config')).toBe('x1~abc');
  });

  test('reads and round-trips a shared set URL parameter', () => {
    const state = readSessionRouteState('https://toil.fyi/?set=s1~testpayload');
    expect(state.sharedSet).toBe('s1~testpayload');

    const nextSearch = buildSessionRouteSearch(state, {});
    expect(nextSearch.set).toBe('s1~testpayload');
  });

  test('reads a shared YouTube video and start offset', () => {
    const state = readSessionRouteState(
      'https://toil.fyi/?audio=youtube&yt=dQw4w9WgXcQ&t=42',
    );

    expect(state.youtubeVideoId).toBe('dQw4w9WgXcQ');
    expect(state.youtubeStartSeconds).toBe(42);
  });

  test('rejects a malformed YouTube id rather than loading a broken embed', () => {
    const state = readSessionRouteState('https://toil.fyi/?yt=not-an-id');

    expect(state.youtubeVideoId).toBeNull();
  });

  test('round-trips the YouTube video through the canonical url', () => {
    const url = buildCanonicalUrl(
      {
        presetId: null,
        collectionTag: null,
        panel: null,
        audioSource: 'youtube',
        agentMode: false,
        youtubeVideoId: 'dQw4w9WgXcQ',
        youtubeStartSeconds: 42,
      },
      'https://toil.fyi/',
    );

    expect(url.searchParams.get('yt')).toBe('dQw4w9WgXcQ');
    expect(url.searchParams.get('t')).toBe('42');
    expect(readSessionRouteState(url.toString()).youtubeVideoId).toBe(
      'dQw4w9WgXcQ',
    );
  });

  test('omits a start offset when no video is set', () => {
    const search = buildSessionRouteSearch(
      {
        presetId: null,
        collectionTag: null,
        panel: null,
        audioSource: 'demo',
        agentMode: false,
        youtubeVideoId: null,
        youtubeStartSeconds: 42,
      },
      {},
    );

    expect(search.t).toBeUndefined();
    expect(search.yt).toBeUndefined();
  });

  test('normalizes supported panel and audio aliases', () => {
    const state = readSessionRouteState(
      'https://toil.fyi/?tool=looks&audio=mic',
    );

    expect(state.panel).toBe('browse');
    expect(state.audioSource).toBe('microphone');
  });

  test('prefers canonical tool over legacy panel when both are present', () => {
    const state = readSessionRouteState(
      'https://toil.fyi/?tool=settings&panel=looks',
    );

    expect(state.panel).toBe('settings');
  });

  test('normalizes canonical values case-insensitively', () => {
    const state = readSessionRouteState(
      'https://toil.fyi/?tool=EDITOR&audio=YOUTUBE',
    );

    expect(state.panel).toBe('editor');
    expect(state.audioSource).toBe('youtube');
  });

  test('preserves the capture workspace in canonical urls', () => {
    const state = readSessionRouteState('https://toil.fyi/?tool=CAPTURE');
    expect(state.panel).toBe('capture');
  });

  test('preserves file audio route state in canonical session urls', () => {
    const state = readSessionRouteState('?audio=file');

    expect(state.audioSource).toBe('file');

    const search = stringifyPlainSearch(
      buildSessionRouteSearch(
        {
          presetId: null,
          collectionTag: null,
          panel: null,
          audioSource: 'file',
          agentMode: false,
          previewMode: false,
        },
        parsePlainSearch('?landing=1&audio=demo'),
      ),
    );

    expect(search).toBe('?landing=1&audio=file');

    const url = buildCanonicalUrl(
      {
        presetId: null,
        collectionTag: null,
        panel: null,
        audioSource: 'file',
        agentMode: false,
        previewMode: false,
      },
      'https://toil.fyi/milkdrop/?landing=1&audio=demo',
    );

    expect(url.pathname).toBe('/');
    expect(url.search).toBe('?landing=1&audio=file');
  });

  test('preserves unrelated query params while writing canonical urls', () => {
    const url = buildCanonicalUrl(
      {
        presetId: 'signal-bloom',
        collectionTag: 'collection:cream-of-the-crop',
        panel: 'settings',
        audioSource: 'demo',
        agentMode: true,
        previewMode: false,
      },
      'https://toil.fyi/milkdrop/?landing=1&experience=milkdrop',
    );

    expect(url.pathname).toBe('/');
    expect(url.search).toBe(
      '?landing=1&preset=signal-bloom&collection=collection%3Acream-of-the-crop&tool=settings&audio=demo&agent=true',
    );
  });

  test('drops legacy-only params after canonicalization', () => {
    const url = buildCanonicalUrl(
      {
        presetId: null,
        collectionTag: null,
        panel: null,
        audioSource: null,
        agentMode: false,
        previewMode: false,
      },
      'https://toil.fyi/milkdrop/?experience=seary&panel=browse&audio=demo',
    );

    expect(url.pathname).toBe('/');
    expect(url.search).toBe('');
  });

  test('normalizes collection tags consistently', () => {
    expect(normalizeCollectionTag('cream-of-the-crop')).toBe(
      'collection:cream-of-the-crop',
    );
    expect(normalizeCollectionTag('collection:classic-milkdrop')).toBe(
      'collection:classic-milkdrop',
    );
    expect(normalizeCollectionTag('   ')).toBeNull();
  });

  test('parses and rewrites plain search params without json encoding', () => {
    expect(parsePlainSearch('?landing=1&agent=true')).toEqual({
      landing: '1',
      agent: 'true',
    });

    expect(
      stringifyPlainSearch(
        buildSessionRouteSearch(
          {
            presetId: 'signal-bloom',
            collectionTag: null,
            panel: null,
            audioSource: null,
            agentMode: true,
            previewMode: false,
          },
          parsePlainSearch('?landing=1&experience=milkdrop'),
        ),
      ),
    ).toBe('?landing=1&preset=signal-bloom&agent=true');
  });

  test('parses and writes embedded preview mode', () => {
    const state = readSessionRouteState(
      'https://toil.fyi/?agent=true&embedded=true&preset=signal-bloom',
    );

    expect(state.previewMode).toBe(true);

    const search = stringifyPlainSearch(
      buildSessionRouteSearch(
        {
          presetId: 'signal-bloom',
          collectionTag: null,
          panel: null,
          audioSource: 'demo',
          agentMode: true,
          previewMode: true,
        },
        {},
      ),
    );

    expect(search).toBe(
      '?preset=signal-bloom&audio=demo&agent=true&embedded=true',
    );
  });

  test('accepts public embed and chromeless aliases', () => {
    expect(
      readSessionRouteState('https://toil.fyi/?embed=true').previewMode,
    ).toBe(true);
    expect(
      readSessionRouteState('https://toil.fyi/?chromeless=true').previewMode,
    ).toBe(true);

    const canonical = buildCanonicalUrl(
      readSessionRouteState(
        'https://toil.fyi/?preset=signal-bloom&chromeless=true',
      ),
      'https://toil.fyi/?preset=signal-bloom&chromeless=true',
    );
    expect(canonical.search).toBe('?preset=signal-bloom&embedded=true');
  });

  test('opens semantic discovery and author paths as filtered browse views', () => {
    const topic = readSessionRouteState('https://toil.fyi/discover/fractal');
    expect(topic.panel).toBe('browse');
    expect(topic.discovery).toEqual(
      expect.objectContaining({
        kind: 'topic',
        slug: 'fractal',
        label: 'Fractal',
        searchQuery: 'fractal',
      }),
    );

    const author = readSessionRouteState('https://toil.fyi/author/geiss');
    expect(author.panel).toBe('browse');
    expect(author.discovery).toEqual(
      expect.objectContaining({
        kind: 'author',
        slug: 'geiss',
        label: 'Geiss',
        author: 'Geiss',
      }),
    );
  });

  test('encodes and decodes preset source code in url hash fragments', () => {
    const milkSource = '[preset00]\nfRating=5.000\nwave_r=0.5';
    const hash = buildPresetCodeHash(milkSource);

    expect(hash).toContain('#code=');
    const decoded = decodePresetCodeFromHash(hash);
    expect(decoded).toBe(milkSource);
  });

  test('writes a live-edited source into a #code= hash that round-trips', () => {
    const remixed = '[preset00]\nfRating=9.900\nwave_r=0.9';
    const url = buildRemixShareUrl(
      'https://toil.fyi/?preset=signal-bloom&audio=demo',
      remixed,
    );

    const parsed = new URL(url);
    expect(parsed.pathname).toBe('/');
    expect(parsed.search).toBe('?preset=signal-bloom&audio=demo');
    expect(decodePresetCodeFromHash(parsed.hash)).toBe(remixed);
  });

  test('replaces a stale #code= hash when the source changes again', () => {
    const first = buildRemixShareUrl(
      'https://toil.fyi/?preset=signal-bloom',
      'a',
    );
    const second = buildRemixShareUrl(first, 'b');

    const parsed = new URL(second);
    expect(decodePresetCodeFromHash(parsed.hash)).toBe('b');
  });

  test('removes the #code= hash when the session is clean again', () => {
    const clean = buildRemixShareUrl(
      'https://toil.fyi/?preset=signal-bloom#code=whatever',
      null,
    );

    const parsed = new URL(clean);
    expect(parsed.hash).toBe('');
    expect(parsed.search).toBe('?preset=signal-bloom');
  });

  test('reads a link from before the encoder as the latin-1 it was', () => {
    // `btoa('\u00C3\u00A9')` — what an older build wrote for source
    // containing 'Ã©'. Those bytes, C3 A9, are also valid UTF-8 for 'é', so
    // a decoder that infers the encoding from UTF-8 validity opens this link
    // with source its author never typed. The marker on new payloads is what
    // keeps the two apart.
    expect(decodePresetCodeFromHash('#code=w6k%3D')).toBe('\u00C3\u00A9');
  });

  test('carries source that is not latin-1 encodable', () => {
    const href = 'https://toil.fyi/?preset=signal-bloom';
    // `btoa` throws on anything outside Latin-1, so an emoji or a CJK
    // comment used to drop the whole hash and share a link that silently
    // omitted the edits it claimed to carry. The bytes are UTF-8 now.
    const source = 'warp = 1; // \u{1F600} \u6E29\u5EA6';
    const shared = buildRemixShareUrl(href, source);

    expect(decodePresetCodeFromHash(new URL(shared).hash)).toBe(source);
  });
  test('a draft that fits the budget keeps the exact raw hash', () => {
    // The compressed encoding only pays where the raw one fails, so every
    // link that already fit keeps the bytes previous builds wrote.
    const remixed = '[preset00]\nfRating=9.900\nwave_r=0.9';
    const url = buildRemixShareUrl(
      'https://toil.fyi/?preset=signal-bloom&audio=demo',
      remixed,
    );
    expect(new URL(url).hash).toContain('#code=u1~');
    expect(decodePresetCodeFromHash(new URL(url).hash)).toBe(remixed);
  });

  test('an over-budget draft travels as a compressed payload and round-trips', () => {
    // 17% of the bundled catalog cannot fit raw; compressing carries all
    // of it. The source carries text beyond Latin-1 to prove the compressed
    // path keeps the UTF-8 guarantee the u1~ encoder added.
    const source = `// 🎛 ゆらぎ — café\n${incompressibleDraft(1_000)}`;
    // The raw encoding is over budget; that is what makes this draft a
    // compressed link rather than a refused one.
    expect(
      'https://toil.fyi/'.length + buildPresetCodeHash(source).length,
    ).toBeGreaterThan(MAX_REMIX_URL_LENGTH);

    const url = buildRemixShareUrl('https://toil.fyi/', source);
    expect(url.length).toBeLessThanOrEqual(MAX_REMIX_URL_LENGTH);
    const hash = new URL(url).hash;
    expect(hash).toContain('#code=z1~');
    expect(decodePresetCodeFromHash(hash)).toBe(source);
  });

  test('rejects impractical URLs instead of returning a stale draft', () => {
    expect(() =>
      buildRemixShareUrl(
        'https://toil.fyi/?preset=signal-bloom#code=stale',
        incompressibleDraft(3_000),
      ),
    ).toThrow('too long');
  });

  test('a corrupt compressed payload decodes to nothing, not garbage', () => {
    // Valid base64url, not a deflate stream: inflate fails, and the link
    // must read as empty rather than handing back source nobody wrote.
    expect(decodePresetCodeFromHash('#code=z1~bm9wZQ')).toBeNull();
  });

  test('counts the complete escaped URL against the sharing budget', () => {
    const base = buildRemixShareUrl('https://toil.fyi/', 'abc');
    const atLimit = `https://toil.fyi/?pad=${'x'.repeat(16000 - base.length - 5)}`;
    expect(buildRemixShareUrl(atLimit, 'abc').length).toBe(16000);
    expect(() => buildRemixShareUrl(`${atLimit}x`, 'abc')).toThrow('too long');
  });

  test('rejects malformed versioned UTF-8 and preserves legacy Latin-1', () => {
    expect(decodePresetCodeFromHash('#code=u1~%2Fw%3D%3D')).toBeNull();
    expect(decodePresetCodeFromHash('#code=%2Fw%3D%3D')).toBe('ÿ');
    expect(decodePresetCodeFromHash('#code=%%%')).toBeNull();
  });

  test('refuses a compressed link that inflates past the source cap', () => {
    // 2 MiB of one byte deflates to about 2 KB: well inside the link budget,
    // so only the cap on decoded size stops it.
    const hash = compressedHash(new Uint8Array(2 << 20).fill(65));
    expect(hash.length).toBeLessThan(MAX_REMIX_URL_LENGTH);
    expect(decodePresetCodeFromHash(hash)).toBeNull();
  });

  test('refuses a compressed link longer than any link the app writes', () => {
    // Under the source cap once decoded, so only the input-length check
    // stops it: that check is what bounds inflate time, which keeps growing
    // with input after the output buffer is full.
    const bytes = new TextEncoder().encode(incompressibleDraft(3000));
    expect(bytes.length).toBeLessThan(1 << 20);
    const hash = compressedHash(bytes);
    expect(hash.length).toBeGreaterThan(MAX_REMIX_URL_LENGTH);
    expect(decodePresetCodeFromHash(hash)).toBeNull();
  });
});

/** A `#code=z1~` hash for raw bytes, bypassing the builder's budget. */
function compressedHash(bytes: Uint8Array): string {
  const compressed = deflateSync(bytes);
  let binary = '';
  for (const byte of compressed) binary += String.fromCharCode(byte);
  const base64Url = btoa(binary)
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_')
    .replace(/=+$/u, '');
  return `#code=${encodeURIComponent(`z1~${base64Url}`)}`;
}
