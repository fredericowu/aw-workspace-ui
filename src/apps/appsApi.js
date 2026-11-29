// Apps-framework HTTP surface the Apps view consumes. Thin wrappers over the
// aw-workspace endpoints (F1–F5); relative `/api/*` is rewritten to the BYOD
// workspace API by the apiBase.js global shim.
import { apiFetch } from '../auth';
import { asArray } from '../lib/asArray';
import { setAppsListRevision } from './contributionsRevision';

async function json(res) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = body?.error || `${res.status} ${res.statusText}`;
    const err = new Error(msg);
    err.status = res.status; // lets callers tell a definitive 4xx from a transient 5xx
    throw err;
  }
  return body;
}

// GET /api/apps — installed apps (with has_config / config_schema / frontend).
// A 200 whose body isn't valid JSON (tunnel hiccup, an edge/proxy serving
// HTML with status 200, a truncated body) resolves `json()`'s body to `{}` —
// truthy, so a naive `(installed || []).filter(...)` consumer doesn't catch
// it. asArray() makes the bare-array shape this endpoint actually returns
// the only shape callers ever see, and also protects whatever gets cached
// via writeCachedInstalled() from poisoning localStorage for next time.
export function listInstalledApps() {
  return apiFetch('/api/apps').then((res) => {
    // Which contributions revision the answering worker is at (X-Apps-Revision),
    // so a caller can tell a lagging worker's list from a converged one.
    setAppsListRevision(res.headers?.get?.('X-Apps-Revision') ?? null);
    return json(res);
  }).then(asArray);
}

// GET /api/apps/-/catalog — marketplace catalog (available apps).
export function fetchCatalog(refresh = false) {
  return apiFetch(`/api/apps/-/catalog${refresh ? '?refresh=true' : ''}`).then(json);
}

// GET /api/apps/-/contributions — frontend contributions (declarative + code).
// NOT wrapped in asArray(): the payload is an object keyed by `nav`/
// `frontend`/`windows`/`settings` etc, not a bare array — asArray() would
// coerce the whole thing to `[]` and break every consumer. Every consumer
// (wireContributions.jsx, appWindowChrome.js, AppConfigBody.jsx) already
// guards its own key with `contributions?.key || []`, which also covers the
// same-shaped `{}` fallback this endpoint's json() helper can produce, so no
// change needed here.
export function fetchContributions() {
  return apiFetch('/api/apps/-/contributions').then(json);
}

// POST /api/apps/install — kicks off a catalog app install (repo/ref, F3
// flow) in the BACKGROUND; returns immediately with {app_id, status:
// "installing"} (202) instead of blocking on the fetch + apt install, which
// takes long enough for the BYOD tunnel to drop the request. Poll
// getInstallStatus() for progress.
//
// No `signed` here on purpose: the workspace derives trust from marketplace-
// catalog membership (src/apps/catalog.py::is_marketplace_app) and ignores
// anything the client asserts. This used to send `signed: true` for every
// install, which read as if the SPA got to decide — and hid that a caller
// omitting it (the CLI) produced an UNSIGNED install of a catalog app, whose
// `ui:code` was then refused and whose whole frontend silently vanished.
export function installApp({ repo, ref, app_id, granted_permissions, config }) {
  return apiFetch('/api/apps/install', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo, ref, app_id, granted_permissions, config }),
  }).then(json);
}

// GET /api/apps/{slug}/install-status — poll a background install kicked off
// by installApp(). status is "installing" | "installed" | "failed" (+ error).
export function getInstallStatus(slug) {
  return apiFetch(`/api/apps/${encodeURIComponent(slug)}/install-status`).then(json);
}

// DELETE /api/apps/{slug} — hot-uninstall (drain + journal reverse-replay).
export function uninstallApp(slug) {
  return apiFetch(`/api/apps/${encodeURIComponent(slug)}`, { method: 'DELETE' }).then(json);
}

// POST /api/apps/{slug}/update — bump an installed app to the catalog's
// current version (app-update-mechanism ADR). Same async job contract as
// installApp: kicks off in the background and returns immediately; poll
// getInstallStatus(slug) for progress/completion.
export function updateApp(slug) {
  return apiFetch(`/api/apps/${encodeURIComponent(slug)}/update`, { method: 'POST' }).then(json);
}

// POST /api/apps/install-my-apps — reconcile the user's registry into this ws.
export function installMyApps() {
  return apiFetch('/api/apps/install-my-apps', { method: 'POST' }).then(json);
}

// GET /api/apps/{slug}/versions — tagged release history for the pin/rollback
// Version window: {slug, installed_version, catalog_version, versions:[{ref,version}]}.
export function getAppVersions(slug) {
  return apiFetch(`/api/apps/${encodeURIComponent(slug)}/versions`).then(json);
}

// POST /api/apps/{slug}/version — pin/rollback to an explicit tagged ref
// (older or newer than what's installed). Same async job contract as
// installApp/updateApp: kicks off in the background, poll getInstallStatus().
export function setAppVersion(slug, { ref, version }) {
  return apiFetch(`/api/apps/${encodeURIComponent(slug)}/version`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref, version }),
  }).then(json);
}
