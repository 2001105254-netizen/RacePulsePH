export const DEV_FUNCTIONS_PROXY_PREFIX = '/_dev-functions';

const CLOUD_FUNCTIONS_ORIGIN = 'https://asia-southeast1-racepulseph.cloudfunctions.net';
const ALLOWED_DEV_PROXY_FUNCTIONS = new Set(['accessApi', 'communityApi']);
const SAFE_SUBPATH_RE = /^[a-zA-Z0-9/_-]{1,120}$/;

/**
 * Validates and builds the fixed production Cloud Functions target URL for the
 * local development proxy. Strictly blocks arbitrary hosts, unallowlisted functions,
 * query injection, and path traversal.
 */
export function resolveDevProxyUpstreamUrl(fnName: string, rawSubPath: string): string | null {
  if (!ALLOWED_DEV_PROXY_FUNCTIONS.has(fnName)) {
    return null;
  }
  const cleanSubPath = String(rawSubPath || '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!cleanSubPath || cleanSubPath.includes('..') || cleanSubPath.includes('//')) {
    return null;
  }
  if (!SAFE_SUBPATH_RE.test(cleanSubPath)) {
    return null;
  }
  return `${CLOUD_FUNCTIONS_ORIGIN}/${fnName}/${cleanSubPath}`;
}
