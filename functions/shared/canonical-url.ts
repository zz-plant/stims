// The one indexable form of a toil.fyi URL. Imported by the edge middleware
// (functions/_middleware.ts), which answers any other form with a 301.

/** The host search engines should index; every canonical tag names it. */
export const CANONICAL_HOST = 'toil.fyi';

/**
 * Hosts that serve the same Worker but should never be indexed. Before this
 * redirect, www.toil.fyi answered 200 and the hub and preset pages built their
 * canonical from the request host, so each www page named itself canonical and
 * Search Console tracked hundreds of www duplicates.
 */
const ALTERNATE_HOSTS = new Set(['www.toil.fyi']);

/**
 * Private Use Area characters (U+E000 to U+F8FF), percent-encoded, at the end
 * of a path or query. AI chat apps put citation markers in this range and they
 * stay on links copied out of an answer, so visitors arrived at
 * `/author/loadus%EE%85%8D...` and got a 404.
 */
const TRAILING_PRIVATE_USE =
  /(?:%EE%[89AB][0-9A-F]%[89AB][0-9A-F]|%EF%(?:[89][0-9A-F]|A[0-3])%[89AB][0-9A-F])+$/i;

/**
 * A permanent redirect to the one indexable form of `url`: the canonical host,
 * with trailing Private Use Area characters removed. `null` when the URL is
 * already in that form. Only GET and HEAD are redirected, so a form post or
 * API call is never turned into a GET.
 */
export function canonicalUrlRedirect(
  method: string,
  url: URL,
): Response | null {
  if (method !== 'GET' && method !== 'HEAD') return null;
  const target = new URL(url.toString());
  if (ALTERNATE_HOSTS.has(target.hostname)) target.hostname = CANONICAL_HOST;
  const pathname = target.pathname.replace(TRAILING_PRIVATE_USE, '');
  if (pathname !== target.pathname) target.pathname = pathname || '/';
  const search = target.search.replace(TRAILING_PRIVATE_USE, '');
  if (search !== target.search) target.search = search;
  if (target.toString() === url.toString()) return null;
  return Response.redirect(target.toString(), 301);
}
