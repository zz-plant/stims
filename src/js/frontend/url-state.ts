/**
 * URL <-> session-state: the single place that encodes the visualizer's
 * shareable state into the address bar and decodes it back.
 *
 * Owns: the `#` fragment payload (deflated, bounded on inflate), the preset
 * lineage ref, the session-route keys in the search string, and canonical
 * link creation for shared/embedded pages. Deliberately leaves the audio
 * source's permission flow, panel DOM, and the runtime's live state to the
 * modules that own those; this module only round-trips what a URL can carry.
 */
import { deflateSync, strFromU8, strToU8 } from 'fflate';
import { embedLineageFields } from 'milkdrop-toolchain/src/preset-lineage-fields.ts';
import { resolveSemanticRoute } from '../../../functions/discover-slugs.ts';
import {
  normalizeCollectionTag,
  parseURLParams,
  type VisualDriverParam,
} from '../core/url-params.ts';
import type { MilkdropPresetLineageRef } from '../milkdrop/types.ts';
import { boundedInflate } from '../utils/bounded-inflate.ts';
import type {
  AudioSource,
  PanelState,
  SessionRouteState,
} from './contracts.ts';
import { readSharedVideoArrival } from './shared-video-arrival.ts';

export { normalizeCollectionTag };

const SESSION_ROUTE_SEARCH_KEYS = [
  'experience',
  'panel',
  'tool',
  'preset',
  'collection',
  'audio',
  'agent',
  'embedded',
  'preview',
  'embed',
  'chromeless',
  'overlays',
  'yt',
  't',
  'set',
  'driver',
  'config',
] as const;

export function readSessionRouteStateFromSearch(
  search: Record<string, unknown>,
): SessionRouteState {
  const parsed = parseURLParams(search);
  // A room or stream link with no source still has to open onto a moving
  // stage, not the launch page: nobody is there to press Play.
  const unattendedSource = parsed.room.enabled || parsed.stream ? 'demo' : null;
  return {
    presetId: parsed.routing.presetId,
    collectionTag: parsed.routing.collectionTag,
    panel: parsed.routing.panel as PanelState,
    audioSource: (parsed.routing.audioSource ??
      unattendedSource) as AudioSource | null,
    agentMode: parsed.routing.agentMode,
    previewMode: parsed.routing.previewMode,
    hideOverlays: parsed.routing.hideOverlays,
    invalidExperienceSlug: parsed.routing.invalidExperienceSlug,
    invalidPanel: parsed.routing.invalidPanel,
    youtubeVideoId: parsed.routing.youtubeVideoId,
    youtubeStartSeconds: parsed.routing.youtubeStartSeconds,
    sharedSet: parsed.routing.sharedSet,
    visualDriver: parsed.routing.visualDriver,
    sceneConfig: parsed.routing.sceneConfig,
  };
}

export function parsePlainSearch(searchStr: string) {
  const params = new URLSearchParams(
    searchStr.startsWith('?') ? searchStr.slice(1) : searchStr,
  );
  const search: Record<string, unknown> = {};

  for (const [key, value] of params) {
    const previousValue = search[key];
    if (typeof previousValue === 'undefined') {
      search[key] = value;
      continue;
    }

    search[key] = Array.isArray(previousValue)
      ? [...previousValue, value]
      : [previousValue, value];
  }

  return search;
}

export function stringifyPlainSearch(search: Record<string, unknown>) {
  const params = new URLSearchParams();

  for (const [key, value] of Object.entries(search)) {
    if (value == null) {
      continue;
    }

    if (Array.isArray(value)) {
      value.forEach((entry) => {
        if (entry != null) {
          params.append(key, String(entry));
        }
      });
      continue;
    }

    params.set(key, String(value));
  }

  const serializedSearch = params.toString();
  return serializedSearch ? `?${serializedSearch}` : '';
}

export function buildSessionRouteSearch(
  state: SessionRouteState,
  search: Record<string, unknown>,
) {
  const nextSearch = { ...search };

  SESSION_ROUTE_SEARCH_KEYS.forEach((key) => {
    delete nextSearch[key];
  });

  if (state.presetId) {
    nextSearch.preset = state.presetId;
  }
  if (state.collectionTag) {
    nextSearch.collection = state.collectionTag;
  }
  if (state.panel) {
    nextSearch.tool = state.panel;
  }
  if (state.audioSource) {
    nextSearch.audio = state.audioSource;
  }
  if (state.agentMode) {
    nextSearch.agent = 'true';
  }
  if (state.previewMode) {
    nextSearch.embedded = 'true';
  }
  if (state.hideOverlays) {
    nextSearch.overlays = '0';
  }
  if (state.invalidExperienceSlug) {
    nextSearch.experience = state.invalidExperienceSlug;
  }
  if (state.youtubeVideoId) {
    nextSearch.yt = state.youtubeVideoId;
    // Only carry an offset alongside a video — a bare `t` means nothing.
    if (state.youtubeStartSeconds && state.youtubeStartSeconds > 0) {
      nextSearch.t = String(Math.floor(state.youtubeStartSeconds));
    }
  }
  if (state.sharedSet) {
    nextSearch.set = state.sharedSet;
  }
  if (state.visualDriver) {
    nextSearch.driver = state.visualDriver;
  }
  if (state.sceneConfig) {
    nextSearch.config = state.sceneConfig;
  }

  return nextSearch;
}

export function readSessionRouteState(
  input: string | URL | Location | undefined = typeof window !== 'undefined'
    ? window.location
    : undefined,
): SessionRouteState {
  const url =
    typeof input === 'string'
      ? new URL(input, 'https://toil.fyi')
      : input instanceof URL
        ? input
        : new URL(input?.href ?? 'https://toil.fyi/');

  const state = readSessionRouteStateFromSearch(parsePlainSearch(url.search));
  if (/^\/s\/[a-f0-9]{64}$/.test(url.pathname)) {
    const shared = readSharedVideoArrival();
    if (shared && !state.presetId)
      return { ...state, presetId: shared.presetId, panel: 'editor' };
  }
  const discovery = resolveSemanticRoute(url.pathname);
  if (!discovery) return state;

  return {
    ...state,
    collectionTag: state.collectionTag ?? discovery.collectionTag ?? null,
    panel: state.panel ?? 'browse',
    discovery,
  };
}

export function buildCanonicalUrl(
  state: SessionRouteState,
  input: string | URL | Location | undefined = typeof window !== 'undefined'
    ? window.location
    : undefined,
) {
  const url =
    typeof input === 'string'
      ? new URL(input, 'https://toil.fyi')
      : input instanceof URL
        ? new URL(input.toString())
        : new URL(input?.href ?? 'https://toil.fyi/');

  url.pathname = '/';
  url.search = stringifyPlainSearch(
    buildSessionRouteSearch(state, parsePlainSearch(url.search)),
  );
  return url;
}

// Product sharing budget, including the query and percent-escaped payload.
// A draft whose raw encoding exceeds it travels as a compressed payload
// instead; the rare one that still exceeds it can be edited and exported
// as a .milk file.
export const MAX_REMIX_URL_LENGTH = 16_000;
export const REMIX_URL_TOO_LONG =
  'This remix link is too long to share reliably. Your edits are still in the editor. Export the .milk file to share them.';
export const REMIX_URL_FAILED =
  'Could not put your edits in a link. Your edits are still in the editor. Export the .milk file to share them.';

/** Full session URL with the live draft, or no hash when source is null.
 *
 * `lineage` names the draft's remix parents (`derivedFrom` on the preset's
 * catalog entry). A `.milk` export carries them as `remix_of_N_*` fields and
 * import reads them back; a share link had no such channel, so a remix
 * shared as a link arrived as a root work. The fields are embedded in the
 * hashed source — the same channel an export uses — so the receiving import
 * restores them with no changes on its side.
 *
 * Throws on failure so callers cannot mistake a stale URL for the draft. */
export function buildRemixShareUrl(
  input: string | URL,
  source: string | null,
  lineage?: readonly MilkdropPresetLineageRef[],
): string {
  const url =
    typeof input === 'string'
      ? new URL(input, 'https://toil.fyi')
      : new URL(input.toString());
  if (source !== null) {
    const carried = embedLineageFields(source, lineage);
    const rawHash = buildPresetCodeHash(carried);
    if (!rawHash) throw new Error(REMIX_URL_FAILED);
    url.hash = rawHash;
    // The raw encoding carries 83% of the bundled catalog under the
    // sharing budget; the rest still fits as a deflate-raw payload. Only
    // over-budget drafts pay the switch, so every link that already fit
    // keeps the exact bytes previous builds wrote.
    if (url.toString().length > MAX_REMIX_URL_LENGTH) {
      const compressedHash = buildCompressedPresetCodeHash(carried);
      if (compressedHash) {
        url.hash = compressedHash;
      }
    }
  } else {
    url.hash = '';
  }
  const result = url.toString();
  if (source !== null && result.length > MAX_REMIX_URL_LENGTH) {
    throw new Error(REMIX_URL_TOO_LONG);
  }
  return result;
}

/**
 * A link to an experience configuration (#1790): the scene, its driver and
 * the configuration token, on a clean URL. Nothing else from the sender's
 * address is carried: no comfort settings, no room, no video, no history.
 * The seed travels inside the configuration.
 */
export function buildSceneConfigShareUrl(
  input: string | URL,
  {
    presetId,
    driver,
    token,
  }: { presetId: string; driver: VisualDriverParam; token: string },
): string {
  const url = new URL(
    '/',
    typeof input === 'string'
      ? new URL(input, 'https://toil.fyi')
      : new URL(input.toString()),
  );
  url.searchParams.set('preset', presetId);
  url.searchParams.set('driver', driver);
  url.searchParams.set('config', token);
  return url.toString();
}

export function decodePresetCodeFromHash(
  hashInput: string = typeof window !== 'undefined' ? window.location.hash : '',
): string | null {
  const hash = hashInput.startsWith('#') ? hashInput.slice(1) : hashInput;
  if (!hash) return readSharedVideoArrival()?.source ?? null;

  const params = new URLSearchParams(hash);
  const codeParam = params.get('code');
  if (!codeParam) return null;
  // The hash is attacker-controlled and runs through atob on the first
  // render. buildRemixShareUrl never writes one past the sharing budget, so
  // a longer payload did not come from this app; refusing it here bounds
  // every decode path's work before it decodes a byte. The slack over the
  // budget covers percent-escaping of the hash by the browser.
  if (codeParam.length > MAX_REMIX_URL_LENGTH * 3) return null;

  try {
    return decodeBase64ToText(decodeURIComponent(codeParam));
  } catch (_err) {
    try {
      return decodeBase64ToText(codeParam);
    } catch (_err2) {
      return null;
    }
  }
}

/**
 * Marks a payload as UTF-8 bytes rather than the Latin-1 ones links written
 * before this encoder carry.
 *
 * `~` is not in the base64 alphabet and `encodeURIComponent` leaves it
 * alone, so it cannot appear in a legacy payload and cannot change the shape
 * of the encoded hash. The digit is there so another encoding does not have
 * to guess again — the third one exists now, below.
 *
 * The alternative — decoding as UTF-8 and falling back when that throws —
 * looks equivalent but is not: a Latin-1 source containing `Ã©` was stored
 * as the bytes `C3 A9`, which are perfectly valid UTF-8 for `é`, so the
 * strict decode succeeds and hands back source the author never wrote. An
 * explicit marker is the only way to tell the two apart.
 */
const PRESET_CODE_UTF8_PREFIX = 'u1~';

/**
 * The third encoding: the same UTF-8 bytes as `u1~`, deflate-raw-compressed
 * and base64url-encoded. Compressing only pays on the drafts the raw
 * encoding cannot fit under the sharing budget, but those were unsharable
 * before — 17% of the bundled catalog could not travel in a link at all
 * (`bun run lab:link-reach`). Decode reads all three formats, forever, so
 * no link ever goes dark: bare base64 from the first build, `u1~` from the
 * second, `z1~` from this one.
 */
const PRESET_CODE_COMPRESSED_PREFIX = 'z1~';

/**
 * Largest source a compressed link may decode to: about 28x the largest
 * bundled preset (37.5 KB), and far above what fits in a link's budget at
 * any compression ratio preset text reaches.
 */
const MAX_SHARED_PRESET_SOURCE_BYTES = 1 << 20;

/**
 * Base64 for arbitrary bytes, chunked: `btoa` takes a Latin-1 byte string,
 * and a large payload would otherwise hit the argument limit of a single
 * spread call.
 */
function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return btoa(binary);
}

/**
 * Base64 for arbitrary text, via UTF-8.
 *
 * `btoa` takes a Latin-1 byte string, so it throws on any character above
 * U+00FF — one emoji or one CJK comment in a `.milk` source was enough to
 * make the whole remix link silently degrade to a plain view URL while the
 * UI still announced that it carried the draft. Encoding to UTF-8 first
 * removes the limit; the chunking keeps a large source off the argument
 * limit of a single spread call.
 */
function encodeTextToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

/**
 * The inverse, reading the marker rather than guessing: a payload written by
 * this build decodes as UTF-8, and anything without the marker is a link
 * from an older build and is read back as the Latin-1 bytes it was written
 * with, exactly as that build read it.
 */
function decodeBase64ToText(payload: string): string {
  if (payload.startsWith(PRESET_CODE_COMPRESSED_PREFIX)) {
    const compressed = atob(
      base64UrlToBase64(payload.slice(PRESET_CODE_COMPRESSED_PREFIX.length)),
    );
    const bytes = Uint8Array.from(compressed, (c) => c.charCodeAt(0));
    // This runs on the first render of the page, and a hostile payload
    // inflates to ~1000x its length. buildRemixShareUrl never writes a
    // compressed link past the sharing budget, so a longer one did not come
    // from this app.
    const inflated = boundedInflate(bytes, {
      maxInputBytes: MAX_REMIX_URL_LENGTH,
      maxOutputBytes: MAX_SHARED_PRESET_SOURCE_BYTES,
    });
    if (!inflated) {
      throw new Error('compressed preset payload exceeds the size limit');
    }
    return strFromU8(inflated);
  }
  if (!payload.startsWith(PRESET_CODE_UTF8_PREFIX)) {
    return atob(payload);
  }
  const binary = atob(payload.slice(PRESET_CODE_UTF8_PREFIX.length));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function buildPresetCodeHash(milkSource: string): string {
  try {
    const base64 = encodeTextToBase64(milkSource);
    return `#code=${encodeURIComponent(`${PRESET_CODE_UTF8_PREFIX}${base64}`)}`;
  } catch (_err) {
    return '';
  }
}

/** URL-safe base64: every character survives `encodeURIComponent`
 * untouched, so a `z1~` payload never grows when the hash is written. */
function base64UrlFromBase64(base64: string): string {
  return base64.replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
}

function base64UrlToBase64(base64Url: string): string {
  const bare = base64Url.replace(/-/gu, '+').replace(/_/gu, '/');
  return `${bare}${'='.repeat((4 - (bare.length % 4)) % 4)}`;
}

/** The share hash for a deflate-raw-compressed source, or '' when the
 * payload cannot be built. Mirrors `buildPresetCodeHash`'s contract. */
function buildCompressedPresetCodeHash(milkSource: string): string {
  try {
    const base64Url = base64UrlFromBase64(
      bytesToBase64(deflateSync(strToU8(milkSource))),
    );
    return `#code=${encodeURIComponent(`${PRESET_CODE_COMPRESSED_PREFIX}${base64Url}`)}`;
  } catch (_err) {
    return '';
  }
}
