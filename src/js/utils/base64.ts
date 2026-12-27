/**
 * Base64 and URL-safe base64 helpers shared by preset-set and share-link
 * encoding.
 */

export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export function base64UrlFromBase64(base64: string): string {
  return base64.replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
}

export function base64UrlToBase64(base64Url: string): string {
  const bare = base64Url.replace(/-/gu, '+').replace(/_/gu, '/');
  return `${bare}${'='.repeat((4 - (bare.length % 4)) % 4)}`;
}
