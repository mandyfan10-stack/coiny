export const CANONICAL_WEB_APP_URL = 'https://mandyfan10-stack.github.io/coiny/';

/** Capacitor Android uses HTTPS localhost without a port, not a public website. */
export function isBrowserWebLocation(location) {
  if (location?.protocol !== 'https:' && location?.protocol !== 'http:') return false;
  return !(location.protocol === 'https:' && location.hostname === 'localhost' && !location.port);
}
