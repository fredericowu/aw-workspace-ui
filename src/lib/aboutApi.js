// Settings > About data sources. Three independent sources, each may fail on
// its own: core facts (/api/about), the cloud management plane (aw-backend
// /versions + /update) and the desktop loopback bridge (/desktop/v1/*).
import { apiFetch } from '../auth';
import { centralApiUrl, isWorkspaceSpa, workspaceSlug } from '../apiBase';

async function readJson(res) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body?.message || body?.error || body?.detail || `HTTP ${res.status}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

/** Core facts. A core without the route (404) falls back to /api/health for
 *  the version only; `legacy: true` tells the UI to label resources
 *  "needs a newer workspace core". */
export async function fetchCoreAbout() {
  const res = await apiFetch('/api/about');
  if (res.status === 404) {
    const h = await apiFetch('/api/health').then(readJson);
    return {
      legacy: true,
      version: { core: h.version || '', git_head: h.git_head || '', started_at: h.started_at || 0 },
    };
  }
  return readJson(res);
}

export async function fetchHealthVersion() {
  const h = await apiFetch('/api/health').then(readJson);
  return h.version || '';
}

/** Desktop bridge probe. Only a JSON body with kind "aw-desktop" counts: any
 *  other host answers the path with the SPA's 200 text/html fallback. */
export async function probeDesktop() {
  try {
    const res = await fetch('/desktop/v1/about', { credentials: 'omit' });
    const type = res.headers.get('content-type') || '';
    if (!res.ok || !type.includes('application/json')) return null;
    const body = await res.json();
    return body && body.kind === 'aw-desktop' ? body : null;
  } catch {
    return null;
  }
}

/** Asks aw-desktop to OPEN its existing upgrade confirm modal. Never upgrades. */
export async function requestDesktopUpgrade() {
  const res = await fetch('/desktop/v1/upgrade', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

const BRIDGE_ERROR_MESSAGE = "We couldn't check this workspace's storage just now. Try again.";

/** Install readiness on the desktop's own workspace storage. `null` = no bridge (cloud, BYOD, an older desktop):
 *  callers must then behave exactly as before. Anything else is `{ ok, code?, message?, action? }`. */
export async function fetchEnginePreflight() {
  try {
    const res = await fetch('/desktop/v1/engine/preflight', { credentials: 'omit' });
    const type = res.headers.get('content-type') || '';
    if (!type.includes('application/json')) return null;
    // The bridge answered but its handler failed: readiness is unknown, so the install must stay blocked and retryable.
    // (An absent route, 404/405, is "no bridge" and keeps the old behaviour.)
    if (res.status >= 500) return { ok: false, code: 'bridge_error', message: BRIDGE_ERROR_MESSAGE, action: { kind: 'retry', label: 'Try again' } };
    if (!res.ok) return null;
    const body = await res.json();
    return body && typeof body.ok === 'boolean' ? body : null;
  } catch {
    return null;
  }
}

/** User-initiated Free up space. Resolves `{ status, body }`; never throws on an HTTP status. */
export async function requestEngineReclaim() {
  try {
    const res = await fetch('/desktop/v1/engine/reclaim', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: {} };
  }
}

/** Grow-disk picker data and the status of a grow in progress. `null` = no such bridge route (cloud, BYOD, an older
 *  desktop, Windows): the control then does not render. A fetch that fails while the workspace restarts is `undefined`
 *  so a poller can tell "no bridge" from "not answering right now". */
export async function fetchDiskInfo() {
  try {
    const res = await fetch('/desktop/v1/engine/disk', { credentials: 'omit' });
    const type = res.headers.get('content-type') || '';
    if (res.status >= 500) return undefined; // bridge hiccup, not "no route": keep polling
    if (!type.includes('application/json') || !res.ok) return null;
    const body = await res.json();
    return body && Array.isArray(body.options_gib) ? body : null;
  } catch {
    return undefined;
  }
}

/** Starts a disk resize (grow, or shrink with `shrink: true`, which also sends confirm_shrink). Resolves `{ status, body }`;
 *  202 = running. Never throws on an HTTP status. */
export async function requestDiskResize(gib, { shrink = false } = {}) {
  try {
    const res = await fetch('/desktop/v1/engine/disk', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(shrink ? { disk_gib: gib, confirm: true, confirm_shrink: true } : { disk_gib: gib, confirm: true }),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: {} };
  }
}

/** Restore or delete the disk kept from the last shrink. `action` is "restore" or "delete". */
export async function requestPreviousDisk(action) {
  try {
    const res = await fetch('/desktop/v1/engine/disk/previous', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, confirm: true }),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: {} };
  }
}

/** Asks aw-desktop to stop the local engine and quit the app. Resolves `{ status, body }`; 202 = accepted (the app is
 *  about to go away). Anything else, including 0 (no answer) and 404 (an older desktop), means it did not start. */
export async function requestDesktopShutdown() {
  try {
    const res = await fetch('/desktop/v1/shutdown', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: {} };
  }
}

export function cloudSlug() {
  return isWorkspaceSpa() ? workspaceSlug() : null;
}

export async function fetchCloudVersions(slug) {
  const url = centralApiUrl(`/api/workspaces/${encodeURIComponent(slug)}/versions`);
  return apiFetch(url).then(readJson);
}

/** The single mutating call. REJECTS with err.status/err.body on failure. */
export async function updateCloudWorkspace(slug, { force = false } = {}) {
  const q = force ? '?force=true' : '';
  const url = centralApiUrl(`/api/workspaces/${encodeURIComponent(slug)}/update${q}`);
  return apiFetch(url, { method: 'POST' }).then(readJson);
}

export function consoleManageUrl(slug) {
  try {
    const u = new URL(centralApiUrl('/'));
    const apex = u.hostname.replace(/^api\./, '');
    return `${u.protocol}//console.${apex}/workspaces/${encodeURIComponent(slug)}`;
  } catch {
    return null;
  }
}

/** Live macOS permission status from the desktop's AWInput helper. Never prompts. `null` = no route (older desktop,
 *  Windows, cloud); `undefined` = the request failed right now. */
export async function fetchDesktopPermissions() {
  try {
    const res = await fetch('/desktop/v1/permissions', { credentials: 'omit' });
    const type = res.headers.get('content-type') || '';
    if (res.status >= 500) return undefined;
    if (!type.includes('application/json') || !res.ok) return null;
    const body = await res.json();
    return body && Array.isArray(body.rows) ? body : null;
  } catch {
    return undefined;
  }
}

/** Asks the desktop to re-fire a permission prompt or open its System Settings pane. Resolves `{ status, body }`;
 *  body.result is "prompted" or "opened_settings" and never means the access was granted. */
export async function requestDesktopPermission(permission) {
  try {
    const res = await fetch('/desktop/v1/permissions/request', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ permission, confirm: true }),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: {} };
  }
}
