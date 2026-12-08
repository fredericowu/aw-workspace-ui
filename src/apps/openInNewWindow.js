import { apiUrl } from '../apiBase';

// The generic "Open in new window" titlebar action. Core stamps each window
// in /api/apps/-/contributions with `open_in_new_window`: `{ path }` (show),
// `false` (the app opted out) or absent (no standalone page, or an older
// core). The stamp is advisory: this re-checks origin and the owner's
// /api/apps/<app>/ prefix before anything reaches window.open.

function pageOrigin() {
  return typeof window !== 'undefined' ? window.location.origin : '';
}

// Absolute URL to open for this window, or null when the button must not show.
// Resolved at click time too: the active API origin can switch (LAN fast path).
export function openInNewWindowUrl(windowSpec) {
  const stamp = windowSpec?.open_in_new_window;
  const app = windowSpec?.app;
  if (!stamp || typeof stamp !== 'object' || typeof stamp.path !== 'string' || !app) return null;
  if (!/^[a-z][a-z0-9-]*$/.test(app)) return null;
  let url;
  try {
    url = new URL(apiUrl(stamp.path), pageOrigin() || undefined);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const allowed = new URL(apiUrl('/api/'), pageOrigin() || undefined).origin;
    if (url.origin !== allowed && url.origin !== pageOrigin()) return null;
  } catch {
    return null;
  }
  const prefix = `/api/apps/${app}/`;
  // URL parsing normalises dot segments and %2e, so this checks the real path.
  if (!url.pathname.startsWith(prefix)) return null;
  return url.href;
}
