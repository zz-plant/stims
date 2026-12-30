/**
 * Where the relay lives: the stims-sync Worker, or the local copy of it while
 * developing (`bunx wrangler dev --config wrangler.sync.jsonc --port 8787`
 * and `?stageLinkPort=8787`). Only a page served from this machine reads the
 * port, so no link can point a visitor's tab at another server.
 */
import { parseURLParams } from '../../core/url-params.ts';
import { SYNC_BASE } from '../sync-session.ts';

export function readStageLinkBase(
  location: Pick<Location, 'hostname' | 'search'> = window.location,
): string {
  if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
    const port = parseURLParams(location.search).flags.stageLinkPort;
    if (port && /^\d{2,5}$/.test(port)) return `ws://localhost:${port}`;
  }
  return SYNC_BASE.replace(/^http/, 'ws');
}
