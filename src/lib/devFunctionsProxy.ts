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

const PRIVATE_LAN_HOST_RE = /^(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;

function isLocalHubHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || PRIVATE_LAN_HOST_RE.test(host);
}

/**
 * Resolves a Cloud Function base URL.
 * When served over HTTP from a local/LAN Timing Station hub (in both dev and packaged production),
 * routes through the same-origin Express proxy so production Cloud Functions can keep Zero Trust
 * CORS strictly locked to hosted origins.
 */
export function resolveCloudFunctionBaseUrl(params: ResolveCloudFunctionBaseUrlParams): string {
  const configured =
    typeof params.configuredUrl === 'string' ? params.configuredUrl.trim().replace(/\/+$/, '') : '';
  if (configured) {
    return configured;
  }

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

  if (protocol === 'http:' && isLocalHubHostname(hostname)) {
    return `${DEV_FUNCTIONS_PROXY_PREFIX}/${params.functionName}`;
  }

  return params.defaultUrl.replace(/\/+$/, '');
}
