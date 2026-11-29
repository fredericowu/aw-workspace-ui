// AppsMarketplace — the Marketplace panel opened from the Apps view. Loads the
// catalog (GET /api/apps/-/catalog → the curated tekflox/aw-marketplace
// apps.json) and lists AVAILABLE apps, each with an Install button that runs the
// framework install flow (POST /api/apps/install with the catalog app's
// repo/ref). On success the parent refreshes the installed list and, for a
// has_config app, opens its config window.
import { useEffect, useRef, useState } from 'react';
import AppIcon from './AppIcon';
import { wsUrl, notifyWsAuthFailed } from '../auth';
import { createSharedSocket } from '../hooks/useSharedSocket';
import { fetchCatalog, installApp, updateApp, getInstallStatus } from '../apps/appsApi';
import { fetchEnginePreflight, requestEngineReclaim } from '../lib/aboutApi';
import { semverGt } from '../apps/semver';
import { readCachedCatalog, writeCachedCatalog } from '../apps/appsCache';

const POLL_INTERVAL_MS = 2000;

const RESOURCE_LABEL = { low: 'Low', medium: 'Med', high: 'High' };

// The catalog carries no tier marker today, so every install is checked when the desktop bridge answers (an app that
// says it is not a container app is skipped). Cloud and BYOD have no bridge: fetchEnginePreflight() is null there.
const needsStorageCheck = (app) => app?.tier !== 'inprocess';

// Plain-language copy only: no engine, image or container wording outside Settings > About.
const GATE_COPY = {
  title: "Can't install yet",
  free: 'Free up space',
  freeing: 'Freeing up space...',
  retry: 'Try again',
  close: 'Close',
  freeFailed: "Couldn't free up space. Try again, or copy details for support.",
};

function installedAppId(app) {
  return app?.slug || app?.id || app?.app_id;
}

// CPU is the ONLY traffic-light dimension (green=low, amber=medium, red=high).
// Memory and disk are free-form *server-usage* estimates — a size string like
// "~200 MB", or "–" for something that never stays resident (e.g. the git CLI
// just installs; nothing runs in memory). Memory = server RAM (matters for
// heavy apps like aw-browser).
function ResourceBadges({ estimate }) {
  if (!estimate) return null;
  const cpu = estimate.cpu || 'low';
  const fmt = (v) => { const s = (v ?? '-').toString().trim(); return !s || s === '-' ? '–' : s; };
  return (
    <span className="appmkt-resources" aria-label="Resource estimate">
      <span className={`appmkt-res appmkt-res-${cpu}`} title={`CPU: ${RESOURCE_LABEL[cpu] || 'Low'}`}>
        <span className="appmkt-res-dot" aria-hidden="true" />
        CPU
      </span>
      <span className="appmkt-res appmkt-res-estimate" title={`Memory (server RAM): ${fmt(estimate.memory)}`}>
        <span className="appmkt-res-k">Mem</span> {fmt(estimate.memory)}
      </span>
      <span className="appmkt-res appmkt-res-estimate" title={`Disk: ${fmt(estimate.disk)}`}>
        <span className="appmkt-res-k">Disk</span> {fmt(estimate.disk)}
      </span>
    </span>
  );
}

// Renders nothing when the section is empty — an app with no MCP tools simply
// omits that section rather than announcing "None".
function WhatYouGetList({ title, items }) {
  if (!items || items.length === 0) return null;
  return (
    <div className="appmkt-wyg-group">
      <h4 className="appmkt-wyg-title">{title}</h4>
      <ul className="appmkt-wyg-list">
        {items.map((item) => <li key={item}>{item}</li>)}
      </ul>
    </div>
  );
}

// A plain `fetch()` throws exactly this (TypeError, message "Failed to
// fetch") when the connection drops before any response arrives — the
// BYOD tunnel does this to install/update requests that legitimately take
// long enough to complete server-side (see appsApi.js's installApp/
// updateApp comments). It's indistinguishable at the JS level from a real
// network outage, so callers use this to decide whether it's worth
// re-checking install-status before showing a hard failure.
function isDroppedConnectionError(e) {
  const root = e?.cause instanceof TypeError ? e.cause : e;
  return root instanceof TypeError && /fetch/i.test(String(root.message || ''));
}

// Builds a rich, renderable error from a thrown value — a short summary
// for the headline, plus a technical detail block (error name + message,
// and a stack trace when the browser provides one) so a report back to us
// ("it just says Failed to fetch") carries the actual exception instead of
// a paraphrase.
function describeActionError(action, appName, e) {
  const name = e?.name || (e instanceof Error ? 'Error' : typeof e);
  const message = String(e?.message ?? e);
  const summary = appName ? `${action} of ${appName} failed: ${message}` : `${action} failed: ${message}`;
  let detail = `${name}: ${message}`;
  if (e?.stack) detail += `\n\n${e.stack}`;
  const hint = isDroppedConnectionError(e)
    ? 'This usually means the connection dropped before the response arrived, ' +
      'not that the action failed — it can still complete in the background. ' +
      'Already re-checked the current status below.'
    : null;
  return { summary, detail, hint };
}

// Poll GET /api/apps/{slug}/install-status until the background install
// (kicked off by installApp) lands on installed or failed. `alive` is a ref
// so a closed panel / unmounted component stops polling instead of leaking.
// A failed poll request (dropped connection, proxy 502 while the engine is
// busy with a heavy pull) is not an install failure: retry up to
// MAX_POLL_FAILURES consecutive times, then give up with a clear message.
const MAX_POLL_FAILURES = 5;

// An HTTP answer that is definitive (e.g. 404 "not installed") is not a
// transient failure: only network errors (no status), 5xx, 408 and 429 retry.
function isTransientPollError(e) {
  const st = e?.status;
  return st == null || st >= 500 || st === 408 || st === 429;
}

// `settled` (optional ref to a Map app_id -> {status, error}) carries a
// terminal outcome the install-status WebSocket already confirmed, so a poll
// stuck retrying 502s cannot override it with a late error.
export function pollInstallStatus(appId, alive, settled) {
  return new Promise((resolve, reject) => {
    let failures = 0;
    const tick = async () => {
      if (!alive.current) return;
      const ws = settled?.current?.get(appId);
      if (ws) {
        if (ws.status === 'installed') resolve({ status: 'installed' });
        else reject(new Error(ws.error || 'install failed'));
        return;
      }
      try {
        const status = await getInstallStatus(appId);
        if (!alive.current) return;
        failures = 0;
        if (status.status === 'installed') { resolve(status); return; }
        if (status.status === 'failed') { reject(new Error(status.error || 'install failed')); return; }
        setTimeout(tick, POLL_INTERVAL_MS);
      } catch (e) {
        if (!alive.current) return;
        if (!isTransientPollError(e)) { reject(e); return; }
        failures += 1;
        if (failures >= MAX_POLL_FAILURES) {
          reject(new Error(
            `Lost contact with the workspace while checking install progress (${failures} failed checks in a row: ${e?.message || e}). ` +
            'The install may still be running in the background.',
            { cause: e },
          ));
          return;
        }
        setTimeout(tick, POLL_INTERVAL_MS * failures);
      }
    };
    tick();
  });
}

export default function AppsMarketplace({ installedApps, onInstalled, onUninstall, onClose, initialAppId = null, onOtherReleases, onConfig }) {
  // Seeded from the last-known cached catalog (stale-while-revalidate, same
  // cache AppLauncher writes) so opening the Marketplace panel paints the
  // catalog immediately instead of a blank panel while GET
  // /api/apps/-/catalog is in flight — the effect below still revalidates
  // and overwrites both state and cache once the real response lands.
  const [catalog, setCatalog] = useState(() => readCachedCatalog());
  const [error, setError] = useState(null);
  // Install readiness gate: { app, result, working, note } while the desktop's preflight is refusing an install.
  const [gate, setGate] = useState(null);
  const [busy, setBusy] = useState({}); // slug -> true while installing
  const [query, setQuery] = useState('');
  // Pre-selects a catalog app's detail view — e.g. the "More" button on an
  // installed app's settings window jumps straight here instead of the list.
  const [selectedApp, setSelectedApp] = useState(initialAppId);
  const alive = useRef(true);
  const errorDialogRef = useRef(null);
  const gateDialogRef = useRef(null);

  // Set true on setup too: Strict Mode runs setup, cleanup, setup, and the cleanup alone would leave it false.
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    if (error) errorDialogRef.current?.focus();
  }, [error]);

  // The readiness gate is modal: move focus in when it opens, give it back when it closes.
  const gateOpen = !!gate;
  useEffect(() => {
    if (!gateOpen) return undefined;
    const before = document.activeElement;
    gateDialogRef.current?.focus();
    return () => { if (before && before.isConnected && typeof before.focus === 'function') before.focus(); };
  }, [gateOpen]);

  useEffect(() => {
    let mounted = true;
    fetchCatalog()
      .then((data) => { if (mounted) { setCatalog(data); writeCachedCatalog(data); } })
      .catch((e) => { if (mounted) setError(describeActionError('Loading the catalog', '', e)); });
    return () => { mounted = false; };
  }, []);

  // installedApps is null while the parent's own installed-list fetch is
  // still in flight (no cache yet, e.g. right after a workspace restart) —
  // distinct from [] which means "fetch resolved, nothing installed". Don't
  // collapse the two: an Install button drawn for "unknown" would offer to
  // install an app that's already there.
  const installedUnknown = installedApps == null;
  const installedVersions = new Map(
    (installedApps || [])
      .map((a) => [installedAppId(a), a.version])
      .filter(([id]) => !!id)
  );
  const installed = new Set(installedVersions.keys());

  // Live install-status push (workspace WS, see aw-workspace's
  // /ws/apps/install-status) — this is what makes "Installing…" survive a
  // page refresh: on connect the server replays every tracked job's current
  // state, so a reload mid-install (kicked off before this panel even
  // mounted, e.g. from another tab) shows the right button immediately
  // instead of a bare "Install" as if nothing had happened, and every
  // subsequent transition arrives instantly instead of waiting on a poll
  // tick. `notified` dedupes onInstalled — a job can be reported once by the
  // WS and once by doInstall()'s own poll fallback if both are racing.
  const notified = useRef(new Set());
  const settled = useRef(new Map()); // app_id -> terminal WS outcome
  useEffect(() => {
    if (!catalog) return;
    // Reconnect/backoff/close-code handling all live in the shared aw-ws/1
    // client (§7/§9.1) — see hooks/useSharedSocket.js.
    const socket = createSharedSocket({
      url: () => wsUrl('/ws/apps/install-status'),
      onFrame: (msg) => {
        if (msg.type !== 'app_install_status' || !msg.job) return;
        const { app_id, status, error: jobError } = msg.job;
        const app = (catalog.apps || []).find((a) => a.id === app_id);
        if (!app) return;
        if (status === 'installing') {
          settled.current.delete(app_id);
          setBusy((b) => ({ ...b, [app_id]: true }));
          return;
        }
        settled.current.set(app_id, { status, error: jobError });
        setBusy((b) => ({ ...b, [app_id]: false }));
        if (status === 'installed' && !notified.current.has(app_id)) {
          notified.current.add(app_id);
          onInstalled?.(app);
        } else if (status === 'failed') {
          setError(describeActionError('Install', app.name, new Error(jobError || 'unknown error')));
        }
      },
      onStatus: ({ state }) => {
        if (state === 'fatal') notifyWsAuthFailed();
      },
    });
    return socket.retain();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog]);

  // Polling fallback (WS down / never connected) — same resume-after-reload
  // check as before, kept so a dropped WS doesn't leave the button stuck.
  useEffect(() => {
    if (!catalog) return;
    const pending = (catalog.apps || []).filter((app) => !installed.has(app.id));
    pending.forEach((app) => {
      getInstallStatus(app.id)
        .then((status) => {
          if (!alive.current || status.status !== 'installing' || busy[app.id]) return;
          setBusy((b) => ({ ...b, [app.id]: true }));
          pollInstallStatus(app.id, alive, settled)
            .then(() => { if (alive.current && !notified.current.has(app.id)) { notified.current.add(app.id); onInstalled?.(app); } })
            .catch((e) => { if (alive.current) setError(describeActionError('Install', app.name, e)); })
            .finally(() => { if (alive.current) setBusy((b) => ({ ...b, [app.id]: false })); });
        })
        .catch(() => { /* no job / never installed — nothing to resume */ });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog]);

  const doInstall = async (app) => {
    if (busy[app.id]) return;
    notified.current.delete(app.id);
    settled.current.delete(app.id);
    setBusy((b) => ({ ...b, [app.id]: true }));
    setError(null);
    try {
      if (needsStorageCheck(app)) {
        const pre = await fetchEnginePreflight();
        // The Marketplace may have closed while the check was pending: never start an install nobody is looking at.
        if (!alive.current) return;
        if (pre && !pre.ok) {
          setGate({ app, result: pre, working: false, note: null });
          return;
        }
      }
      try {
        await installApp({ repo: app.repo, ref: app.ref, app_id: app.id });
      } catch (e) {
        // The POST itself can be the request that gets dropped (not just the
        // long-running install it kicks off) — fall through to the normal
        // poll rather than assuming nothing started server-side.
        if (!isDroppedConnectionError(e)) throw e;
      }
      await pollInstallStatus(app.id, alive, settled);
      if (alive.current && !notified.current.has(app.id)) {
        notified.current.add(app.id);
        onInstalled?.(app);
      }
    } catch (e) {
      if (alive.current) setError(describeActionError('Install', app.name, e));
    } finally {
      if (alive.current) setBusy((b) => ({ ...b, [app.id]: false }));
    }
  };

  // Update = POST /api/apps/{slug}/update (app-update-mechanism ADR) — same
  // async job/status contract as install (install_jobs.py), so it reuses the
  // same busy/poll/notify plumbing as a fresh install.
  const doUpdate = async (app) => {
    if (busy[app.id]) return;
    notified.current.delete(app.id);
    settled.current.delete(app.id);
    setBusy((b) => ({ ...b, [app.id]: true }));
    setError(null);
    try {
      try {
        await updateApp(app.id);
      } catch (e) {
        // Same tunnel-drop as install — the update may have kicked off
        // server-side even though this response never made it back.
        if (!isDroppedConnectionError(e)) throw e;
      }
      await pollInstallStatus(app.id, alive, settled);
      if (alive.current && !notified.current.has(app.id)) {
        notified.current.add(app.id);
        onInstalled?.(app);
      }
    } catch (e) {
      if (alive.current) setError(describeActionError('Update', app.name, e));
    } finally {
      if (alive.current) setBusy((b) => ({ ...b, [app.id]: false }));
    }
  };

  const doUninstall = async (app) => {
    if (busy[app.id]) return;
    setBusy((b) => ({ ...b, [app.id]: true }));
    setError(null);
    try {
      await onUninstall?.({ slug: app.id, name: app.name, id: app.id });
    } catch (e) {
      if (alive.current) setError(describeActionError('Uninstall', app.name, e));
    } finally {
      if (alive.current) setBusy((b) => ({ ...b, [app.id]: false }));
    }
  };

  const allApps = catalog?.apps || [];
  const q = query.trim().toLowerCase();
  const apps = q
    ? allApps.filter((app) => {
        const haystack = [app.name, app.description, ...(app.tags || [])].join(' ').toLowerCase();
        return haystack.includes(q);
      })
    : allApps;

  const detailApp = selectedApp ? allApps.find((a) => a.id === selectedApp) : null;

  const dismissError = () => setError(null);

  const closeGate = () => setGate(null);
  const freeUpSpace = async () => {
    if (!gate || gate.working) return;
    const { app } = gate;
    setGate((g) => ({ ...g, working: true, note: null }));
    const r = await requestEngineReclaim();
    if (!alive.current) return;
    if (r.status === 200 && r.body?.ok) {
      const pre = await fetchEnginePreflight();
      if (!alive.current) return;
      if (!pre || pre.ok) {
        setGate(null);
        doInstall(app); // space is back: carry on with the install the user asked for
      } else {
        setGate({ app, result: pre, working: false, note: r.body.message || null });
      }
    } else {
      setGate((g) => ({ ...g, working: false, note: r.body?.message || GATE_COPY.freeFailed }));
    }
  };
  const retryGate = () => {
    const app = gate?.app;
    setGate(null);
    if (app) doInstall(app);
  };

  const installButton = (app, { detail = false } = {}) => {
    const isInstalled = installed.has(app.id);
    if (isInstalled) {
      const installedVersion = installedVersions.get(app.id);
      const outdated = app.version && installedVersion && semverGt(app.version, installedVersion);
      if (detail) {
        return (
          <button
            type="button"
            className="appmkt-install appmkt-uninstall"
            onClick={(e) => { e.stopPropagation(); doUninstall(app); }}
            disabled={!!busy[app.id]}
            aria-label={`Uninstall ${app.name}`}
          >
            {busy[app.id] ? 'Uninstalling…' : 'Uninstall'}
          </button>
        );
      }
      if (!outdated) {
        return <span className="appmkt-installed" aria-label={`${app.name} installed`}>Installed</span>;
      }
      return (
        <button
          type="button"
          className="appmkt-install appmkt-update"
          onClick={(e) => { e.stopPropagation(); doUpdate(app); }}
          disabled={!!busy[app.id]}
          title={`Installed v${installedVersion} · latest v${app.version}`}
        >
          {busy[app.id] ? 'Updating…' : `Update to v${app.version}`}
        </button>
      );
    }
    if (installedUnknown) {
      return <span className="appmkt-installed" aria-label={`Checking install status of ${app.name}`}>Checking…</span>;
    }
    return (
      <button
        type="button"
        className="appmkt-install"
        onClick={(e) => { e.stopPropagation(); doInstall(app); }}
        disabled={!!busy[app.id]}
      >
        {busy[app.id] ? 'Installing…' : 'Install'}
      </button>
    );
  };

  return (
    <div className="appmkt-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label="Marketplace">
      <div className="appmkt-panel" onClick={(e) => e.stopPropagation()}>
        {detailApp ? (
          <>
            <header className="appmkt-head">
              <div>
                <button type="button" className="appmkt-back" onClick={() => setSelectedApp(null)}>← Back</button>
                <h3 className="appmkt-title">{detailApp.name}</h3>
              </div>
              <button type="button" className="appmkt-close" onClick={onClose} aria-label="Close">✕</button>
            </header>

            <div className="appmkt-detail">
              <div className="appmkt-detail-top">
                <span className="appmkt-icon appmkt-icon-lg">
                  <AppIcon icon={detailApp.icon} label={detailApp.name} size={36} />
                </span>
                <div className="appmkt-detail-meta">
                  <p className="appmkt-detail-publisher">by {detailApp.publisher || 'TekFlox'}</p>
                  <ResourceBadges estimate={detailApp.resource_estimate} />
                </div>
              </div>
              <p className="appmkt-item-desc">{detailApp.description}</p>

              {(detailApp.what_you_get?.mcp_tools?.length
                || detailApp.what_you_get?.ui_screens?.length
                || detailApp.what_you_get?.commands?.length) ? (
                <div className="appmkt-wyg">
                  <h4 className="appmkt-wyg-heading">What you get</h4>
                  <WhatYouGetList title="MCP Tools" items={detailApp.what_you_get?.mcp_tools} />
                  <WhatYouGetList title="UI Screens" items={detailApp.what_you_get?.ui_screens} />
                  <WhatYouGetList title="Runnable commands" items={detailApp.what_you_get?.commands} />
                </div>
              ) : null}

              <div className="appmkt-detail-actions">
                {(() => {
                  const installedApp = (installedApps || []).find((a) => installedAppId(a) === detailApp.id);
                  return installedApp?.has_config && onConfig ? (
                    <button
                      type="button"
                      className="appmkt-other-releases"
                      onClick={(e) => { e.stopPropagation(); onConfig(installedApp); }}
                    >
                      Settings
                    </button>
                  ) : null;
                })()}
                {installed.has(detailApp.id) && onOtherReleases && (
                  <button
                    type="button"
                    className="appmkt-other-releases"
                    onClick={(e) => { e.stopPropagation(); onOtherReleases(detailApp); }}
                  >
                    Other Releases
                  </button>
                )}
                {installButton(detailApp, { detail: true })}
              </div>
            </div>
          </>
        ) : (
          <>
            <header className="appmkt-head">
              <div>
                <h3 className="appmkt-title">Marketplace</h3>
                <p className="appmkt-sub">
                  {catalog ? `${allApps.length} apps available` : 'Loading catalog…'}
                  {catalog?.stale ? ' · showing cached' : ''}
                </p>
              </div>
              <button type="button" className="appmkt-close" onClick={onClose} aria-label="Close">✕</button>
            </header>

            {catalog && allApps.length > 0 && (
              <input
                type="search"
                className="appmkt-search"
                placeholder="Search apps by name, description, or tag…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search apps"
              />
            )}

            {catalog && allApps.length === 0 ? (
              <p className="appmkt-empty">No apps in the catalog.</p>
            ) : catalog && apps.length === 0 ? (
              <p className="appmkt-empty">nenhum app encontrado</p>
            ) : (
              <ul className="appmkt-list">
                {apps.map((app) => (
                  <li
                    className="appmkt-item"
                    key={app.id}
                    onClick={() => setSelectedApp(app.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => { if (e.key === 'Enter') setSelectedApp(app.id); }}
                  >
                    <div className="appmkt-item-main">
                      <span className="appmkt-icon"><AppIcon icon={app.icon} label={app.name} size={22} /></span>
                      <div className="appmkt-item-text">
                        <span className="appmkt-item-name">
                          {app.name}
                          {app.has_config && <span className="appmkt-badge">config</span>}
                        </span>
                        <span className="appmkt-item-publisher">by {app.publisher || 'TekFlox'}</span>
                        <span className="appmkt-item-desc">{app.description}</span>
                        <ResourceBadges estimate={app.resource_estimate} />
                      </div>
                    </div>
                    <div className="appmkt-item-actions">
                      {installButton(app)}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      {gate && (
        <div className="appmkt-error-overlay" onClick={(e) => { e.stopPropagation(); if (!gate.working) closeGate(); }}>
          <div
            className="appmkt-error-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="appmkt-gate-title"
            aria-describedby="appmkt-gate-msg"
            tabIndex={-1}
            ref={gateDialogRef}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !gate.working) { closeGate(); return; }
              if (e.key !== 'Tab') return;
              // Keep Tab inside the dialog.
              const items = [...e.currentTarget.querySelectorAll('button:not([disabled])')];
              if (!items.length) { e.preventDefault(); e.currentTarget.focus(); return; }
              const first = items[0];
              const last = items[items.length - 1];
              const at = document.activeElement;
              if (e.shiftKey && (at === first || at === e.currentTarget)) { e.preventDefault(); last.focus(); }
              else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
            }}
            data-testid="appmkt-gate-modal"
          >
            <div className="appmkt-error-head">
              <h4 id="appmkt-gate-title">{GATE_COPY.title}</h4>
            </div>
            <p className="appmkt-error" id="appmkt-gate-msg" data-testid="appmkt-gate-message">{gate.result.message}</p>
            {gate.note && <p className="appmkt-error-hint" data-testid="appmkt-gate-note">{gate.note}</p>}
            {gate.result.action && gate.result.action.kind !== 'free_up_space' && gate.result.action.kind !== 'retry' && (
              <p className="appmkt-error-hint" data-testid="appmkt-gate-action">{gate.result.action.label}</p>
            )}
            <div className="appmkt-error-actions">
              {gate.result.action?.kind === 'free_up_space' && (
                <button type="button" className="appmkt-error-ok" onClick={freeUpSpace} disabled={gate.working} data-testid="appmkt-gate-free">
                  {gate.working ? GATE_COPY.freeing : (gate.result.action.label || GATE_COPY.free)}
                </button>
              )}
              <button type="button" className="appmkt-error-ok" onClick={retryGate} disabled={gate.working} data-testid="appmkt-gate-retry">{GATE_COPY.retry}</button>
              <button type="button" className="appmkt-error-ok" onClick={closeGate} disabled={gate.working} data-testid="appmkt-gate-close">{GATE_COPY.close}</button>
            </div>
          </div>
        </div>
      )}
      {error && (
        <div
          className="appmkt-error-overlay"
          onClick={(e) => { e.stopPropagation(); dismissError(); }}
        >
          <div
            className="appmkt-error-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="appmkt-error-title"
            aria-describedby="appmkt-error"
            tabIndex={-1}
            ref={errorDialogRef}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === 'Escape') dismissError(); }}
            data-testid="appmkt-error-modal"
          >
            <div className="appmkt-error-head">
              <h4 id="appmkt-error-title">Action failed</h4>
              <button type="button" className="appmkt-error-close" onClick={dismissError} aria-label="Close error">✕</button>
            </div>
            <p className="appmkt-error" id="appmkt-error" data-testid="appmkt-error">{error.summary}</p>
            {error.hint && (
              <p className="appmkt-error-hint" data-testid="appmkt-error-hint">{error.hint}</p>
            )}
            {error.detail && (
              <details className="appmkt-error-detail" data-testid="appmkt-error-detail">
                <summary>Technical details</summary>
                <pre>{error.detail}</pre>
              </details>
            )}
            <div className="appmkt-error-actions">
              <button type="button" className="appmkt-error-ok" onClick={dismissError}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
