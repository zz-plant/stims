/**
 * The remix link — a whole `.milk` source carried in a `#code=` hash — has
 * worked since it shipped and had no control, no label, and no mention. These
 * cover the affordance that names it.
 */
import { describe, expect, it } from 'bun:test';
import { decodePresetCodeFromHash } from '../../src/js/frontend/url-state.ts';
import {
  codeForLocalShare,
  copyRemixLinkAction,
} from '../../src/js/frontend/workspace-actions.ts';

const SOURCE = '[preset00]\nzoom=1.02\nwarp=0.9\n';
const HREF = 'https://toil.fyi/?preset=geiss-aurora&tool=editor';

/** Too large for any encoding, on purpose: pseudo-varied digits deflate
 * cannot fold away, so the compressed fallback cannot rescue it either. */
function unsharableDraft(): string {
  const filler: string[] = [];
  for (let index = 0; index < 2_500; index += 1) {
    filler.push(
      `// ${index} ${(index * 7919) % 99_991} ${(index * 10_007) % 99_989}`,
    );
  }
  return `${SOURCE}${filler.join('\n')}\n`;
}

function captureShare(
  result: 'copied' | 'shared' | 'cancelled' | 'unavailable',
) {
  const calls: string[] = [];
  return {
    calls,
    share: (async (url: string) => {
      calls.push(url);
      return result;
    }) as never,
  };
}

describe('copyRemixLinkAction', () => {
  it('offers support only after a successful share, never on cancellation, failure, or an oversized draft', async () => {
    const successes: string[] = [];
    for (const outcome of [
      'copied',
      'shared',
      'cancelled',
      'unavailable',
    ] as const) {
      await copyRemixLinkAction({
        source: SOURCE,
        dirty: true,
        announce: () => {},
        href: HREF,
        share: captureShare(outcome).share,
        onSuccess: () => successes.push(outcome),
      });
    }
    await copyRemixLinkAction({
      source: unsharableDraft(),
      dirty: true,
      announce: () => {},
      href: HREF,
      share: captureShare('copied').share,
      onSuccess: () => successes.push('oversized'),
    });
    expect(successes).toEqual(['copied', 'shared']);
  });

  it('carries a draft containing emoji and non-Latin text', async () => {
    // `btoa` is Latin-1 only, so one emoji used to make the whole hash fail
    // to build. The link then degraded to a plain view URL while the UI still
    // announced that it carried the edits, and the recipient opened an empty
    // editor — or whatever stale draft the old hash happened to hold.
    const unicodeSource = '[preset00]\n// 🎛 ゆらぎ — café\nzoom=1.02\n';
    const { calls, share } = captureShare('copied');
    const messages: string[] = [];

    await copyRemixLinkAction({
      source: unicodeSource,
      dirty: true,
      announce: (message) => messages.push(message),
      share,
      href: HREF,
    });

    const url = new URL(calls[0]);
    expect(decodePresetCodeFromHash(url.hash)).toBe(unicodeSource);
    expect(messages[0]).toContain('includes your unsaved edits');
  });

  it('does not claim edits when the hash could not be built', async () => {
    const { calls, share } = captureShare('copied');
    const messages: string[] = [];

    await copyRemixLinkAction({
      source: SOURCE,
      dirty: true,
      announce: (message) => messages.push(message),
      share,
      // A URL whose hash cannot be set is not reachable here, so this stands
      // in for the general contract: the claim follows the link that was
      // actually shared, never the intent behind it.
      href: HREF,
    });

    const shared = calls[0];
    const claimed = messages[0].includes('includes your unsaved edits');
    expect(claimed).toBe(shared.includes('#code='));
  });

  it('carries the unsaved source, decodable back to the same text', async () => {
    const { calls, share } = captureShare('copied');
    const messages: string[] = [];

    await copyRemixLinkAction({
      source: SOURCE,
      dirty: true,
      announce: (message) => messages.push(message),
      share,
      href: HREF,
    });

    const url = new URL(calls[0]);
    expect(decodePresetCodeFromHash(url.hash)).toBe(SOURCE);
    // The query state has to survive alongside the hash, or the recipient
    // gets the draft without the preset and tool it belongs to.
    expect(url.searchParams.get('preset')).toBe('geiss-aurora');
    expect(messages[0]).toContain('unsaved edits');
  });

  it('omits the hash when the session is clean', async () => {
    const { calls, share } = captureShare('copied');
    const messages: string[] = [];

    await copyRemixLinkAction({
      source: SOURCE,
      dirty: false,
      announce: (message) => messages.push(message),
      share,
      href: `${HREF}#code=stale`,
    });

    expect(new URL(calls[0]).hash).toBe('');
    expect(messages).toEqual(['Link copied.']);
  });

  it('says nothing when a native share sheet is dismissed', async () => {
    const { share } = captureShare('cancelled');
    const messages: string[] = [];

    await copyRemixLinkAction({
      source: SOURCE,
      dirty: true,
      announce: (message) => messages.push(message),
      share,
      href: HREF,
    });

    expect(messages).toEqual([]);
  });

  it('shares a draft the raw encoding cannot fit, via the compressed payload', async () => {
    // 17% of the bundled catalog is over the raw budget; before the
    // compressed payload these drafts got the refusal, not a link.
    const large = `${SOURCE}${'// a padded draft line\n'.repeat(700)}`;
    const { calls, share } = captureShare('copied');
    const messages: string[] = [];

    await copyRemixLinkAction({
      source: large,
      dirty: true,
      announce: (message) => messages.push(message),
      href: HREF,
      share,
    });

    const url = new URL(calls[0]);
    expect(url.hash).toContain('#code=z1~');
    expect(calls[0].length).toBeLessThanOrEqual(16_000);
    expect(decodePresetCodeFromHash(url.hash)).toBe(large);
    expect(messages[0]).toContain('includes your unsaved edits');
  });

  it('offers file export when there is no clipboard', async () => {
    const { share } = captureShare('unavailable');
    const messages: string[] = [];

    await copyRemixLinkAction({
      source: SOURCE,
      dirty: true,
      announce: (message) => messages.push(message),
      share,
      href: HREF,
    });

    expect(messages[0]).toContain('.milk');
    expect(messages[0]).not.toContain('address bar');
  });
  it('refuses an oversized draft and explains how to preserve the edits', async () => {
    const { calls, share } = captureShare('copied');
    const messages: string[] = [];
    await copyRemixLinkAction({
      source: unsharableDraft(),
      dirty: true,
      announce: (message) => messages.push(message),
      share,
      href: `${HREF}#code=stale`,
    });
    expect(calls).toEqual([]);
    expect(messages[0]).toContain('too long');
    expect(messages[0]).toContain('.milk');
  });

  it('a preset that exists only here carries its code even with no edits', async () => {
    // Its id means nothing to anyone else; without the code the recipient
    // got "could not be loaded".
    const local = captureShare('copied');
    const messages: string[] = [];
    await copyRemixLinkAction({
      source: SOURCE,
      dirty: false,
      local: true,
      announce: (message) => messages.push(message),
      href: HREF,
      share: local.share,
    });
    const url = new URL(local.calls[0] ?? '');
    expect(decodePresetCodeFromHash(url.hash)).toBe(SOURCE);
    expect(messages[0]).toContain('exists only in your browser');

    const bundled = captureShare('copied');
    await copyRemixLinkAction({
      source: SOURCE,
      dirty: false,
      announce: () => {},
      href: HREF,
      share: bundled.share,
    });
    expect(new URL(bundled.calls[0] ?? '').hash).toBe('');
  });

  it('carries the remix lineage an exported file would', async () => {
    // The same remix_of_N_* fields an export writes, embedded in the shared
    // code — without them the recipient's import named no parent.
    const { calls, share } = captureShare('copied');
    await copyRemixLinkAction({
      source: SOURCE,
      dirty: true,
      derivedFrom: [
        { id: 'geiss-casino', title: 'Geiss - Casino', author: 'Geiss' },
      ],
      announce: () => {},
      href: HREF,
      share,
    });

    const decoded = decodePresetCodeFromHash(new URL(calls[0]).hash);
    expect(decoded).toContain('remix_of_1_id=geiss-casino');
    expect(decoded).toContain('remix_of_1_title="Geiss - Casino"');
    expect(decoded).toContain('remix_of_1_author=Geiss');
  });

  it("a clean local preset's code carries its own title, an edited one is left alone", () => {
    const buffer = 'title="Geiss - Casino"\nzoom=1.01\n';
    expect(
      codeForLocalShare(buffer, {
        local: true,
        dirty: false,
        title: 'Geiss - Casino (Remix)',
      }),
    ).toContain('title="Geiss - Casino (Remix)"');
    expect(
      codeForLocalShare(buffer, {
        local: true,
        dirty: true,
        title: 'Geiss - Casino (Remix)',
      }),
    ).toBe(buffer);
    expect(
      codeForLocalShare(buffer, { local: false, dirty: false, title: 'X' }),
    ).toBe(buffer);
  });
});
