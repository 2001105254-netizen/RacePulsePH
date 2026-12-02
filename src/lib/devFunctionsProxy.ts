import { DEV_FUNCTIONS_PROXY_PREFIX, resolveDevProxyUpstreamUrl } from './devFunctionsProxyCore';

export { DEV_FUNCTIONS_PROXY_PREFIX, resolveDevProxyUpstreamUrl };

export interface ResolveCloudFunctionBaseUrlParams {
  configuredUrl?: string;
  defaultUrl: string;
  functionName: 'accessApi' | 'communityApi';
  isDev?: boolean;
  locationProtocol?: string;
  locationHostname?: string;
}

/**
 * Resolves a Cloud Function base URL.
 * In browser DEV mode on http://localhost or http://127.0.0.1 (non-Capacitor),
 * routes through the same-origin local Express dev proxy so production Cloud Functions
 * can keep Zero Trust CORS strictly locked to production origins.
 */
export function resolveCloudFunctionBaseUrl(params: ResolveCloudFunctionBaseUrlParams): string {
  const configured =
    typeof params.configuredUrl === 'string' ? params.configuredUrl.trim().replace(/\/+$/, '') : '';
  if (configured) {
    return configured;
  }

  const isDev =
    params.isDev !== undefined
      ? params.isDev
      : Boolean(typeof import.meta !== 'undefined' && import.meta.env?.DEV);
  const protocol =
    params.locationProtocol !== undefined
      ? params.locationProtocol
      : typeof window !== 'undefined'
        ? window.location.protocol
        : '';
  const hostname =
    params.locationHostname !== undefined
      ? params.locationHostname
      : typeof window !== 'undefined'
        ? window.location.hostname
        : '';

  if (isDev && protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1')) {
    return `${DEV_FUNCTIONS_PROXY_PREFIX}/${params.functionName}`;
  }

  return params.defaultUrl.replace(/\/+$/, '');
}
