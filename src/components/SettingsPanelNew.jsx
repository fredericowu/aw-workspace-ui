// Responsive (2026-08-25): this component is mounted by BOTH shells — the
// desktop floating window (App.jsx) and the mobile sheet (MobileApp.jsx).
// Below 768px the fixed `w-56` sidebar ate 57% of a 390px viewport, so the
// narrow layout is list-then-detail instead: the nav fills the width, tapping
// a section swaps to its content with a back button. Above 768px nothing
// changed — `detailOpen` is not consulted on that path at all.
import { useState, useEffect, useMemo, useSyncExternalStore } from 'react';
import AwConfigTab from './AwConfigTab';
import TcpProxyTab from './TcpProxyTab';
import VpnTab from './VpnTab';
import LocalDnsTab from './LocalDnsTab';
import BackupTab from './BackupTab';
import UsersTab from './UsersTab';
import IntegrationsTab from './IntegrationsTab';
import MarketplaceTab from './MarketplaceTab';
import NetworkingTab from './NetworkingTab';
import VpnsTab from './VpnsTab';
import RemoteHostsTab from './RemoteHostsTab';
import ObservabilityTab from './ObservabilityTab';
import SkillsSection from './SkillsSection';
import AboutTab from './AboutTab';
import DesktopTab from './DesktopTab';
import DesktopPermissionsTab from './DesktopPermissionsTab';
import LegacySettingsTab from './LegacySettingsTab';
import AppConfigBody from './AppConfigBody';
import AppIcon from './AppIcon';
import ErrorBoundary from './ErrorBoundary';
import { listInstalledApps } from '../apps/appsApi';
import { watchAppsList } from '../apps/watchAppsList';
import { buildSettingsIndex, matchSettingsEntry } from '../lib/settingsSearch';
import { ABOUT_SELECTION, DESKTOP_DISK_KEY, DESKTOP_PERMISSIONS_KEY, resolveSelection } from '../lib/settingsSelection';
import { probeDesktop } from '../lib/aboutApi';

// About sits above the General group as its own top-level topic and is the
// default when nothing valid was selected.
const ABOUT_SECTION = { key: 'about', label: 'About', description: 'Workspace version, update, and machine resources.' };

// AW Desktop sits right under About. Shown only when the desktop loopback bridge answers (never in a browser or a hosted workspace).
const DESKTOP_PERMISSIONS_SECTION = { key: DESKTOP_PERMISSIONS_KEY, label: 'Permissions', description: 'AW Desktop permissions: which macOS access is granted or missing, and ask again.' };
const DESKTOP_DISK_SECTION = { key: DESKTOP_DISK_KEY, label: 'Disk', description: 'AW Desktop disk: how full the workspace machine is, and grow or shrink its size.' };

// Settings divider limits (wide layout only).
const NAV_DEFAULT = 224;
const NAV_MIN = 160;
const CONTENT_MIN = 320;
// The separator (w-1) sits between the two panes and eats width from the
// container, so it counts against the content pane's minimum.
const DIVIDER_W = 4;
// Smallest desktop window that fits both panes at their minimums (+2 px for
// the window border), so resizing the window cannot squeeze the content pane.
export const SETTINGS_WINDOW_MIN_W = NAV_MIN + DIVIDER_W + CONTENT_MIN + 2;

const GENERAL_SECTIONS = [
  { key: 'users', label: 'Users', description: 'Guest logins scoped to a fixed list of apps.' },
  { key: 'integrations', label: 'Integrations', description: 'Connect external services and webhooks.' },
  { key: 'marketplace', label: 'Marketplace', description: 'Install and manage apps from the catalog.' },
  { key: 'observability', label: 'Observability', description: 'Metrics, traces and logs for this workspace.' },
  // Was `{ key: 'vpn', label: 'VPN' }` before it was renamed to `networking`:
  // the scope grew from "a VPN with an exit node" to the tenant's whole
  // private mesh, of which the exit gate is one feature. That vacated `vpn`
  // deliberately, anticipating this entry — a separate, sibling section: a
  // real VPN PROFILE manager (upload/edit/delete/NordVPN import), stored on
  // this workspace, vs. Networking's per-host exit-gate/mesh routing. See
  // docs/architecture/vpn-profiles-in-general.md §0 for why these are two
  // screens, not one.
  { key: 'networking', label: 'Networking', description: 'The tenant private mesh, exit nodes and VPN.' },
  { key: 'vpn', label: 'VPNs', description: 'VPN profiles — upload, edit, delete, NordVPN import. Connect or disconnect a saved profile.' },
  { key: 'remote-hosts', label: 'Remote Hosts', description: 'Linked hosts, and how to install aw-remote-host on a new one.' },
  { key: 'backup', label: 'Backup', description: 'Back up and restore workspace state.' },
  { key: 'aw', label: 'AW', description: 'Workspace configuration and appearance.' },
  { key: 'tcp-proxy', label: 'TCP Proxy', description: 'Configure TCP forwarding.' },
  { key: 'workspace-vpn', label: 'Workspace VPN', description: 'Workspace VPN client, server and startup settings.' },
  { key: 'local-dns', label: 'Local Network', description: 'Local DNS and network configuration.' },
  { key: 'skills', label: 'Skills', description: 'Author and manage native and app-contributed skills.' },
  { key: 'legacy-settings', label: 'Legacy settings', description: 'Legacy MCP and AW settings rows, edited as JSON. Not MCP Tools or Feed Subscriber configuration.' },
];

function ChevronDown({ open }) {
  return (
    <svg
      className={`w-3 h-3 shrink-0 text-[var(--color-text-muted)] transition-transform ${open ? 'rotate-0' : '-rotate-90'}`}
      viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
    >
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}

// 767px, not a container width: this has to agree with App.jsx's own
// `window.innerWidth <= 768` shell switch, so the two can never disagree about
// which layout is on screen. A container-width observer would get the forced
// `#mobile` case backwards — that renders the mobile sheet full-bleed on a wide
// display, where the sidebar is the RIGHT layout and a narrow one would be a
// downgrade. The viewport is what actually decides whether there is room.
const DEFAULT_SELECTION = ABOUT_SELECTION;
const GENERAL_KEYS = GENERAL_SECTIONS.map((s) => s.key);

const NARROW_QUERY = '(max-width: 767px)';

function narrowMediaQuery() {
  return typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia(NARROW_QUERY)
    : null;
}

function subscribeNarrow(onChange) {
  const mq = narrowMediaQuery();
  if (!mq) return () => {};
  // addListener is the deprecated spelling, still the only one Safari < 14
  // supports — this screen is read on iPhones, so keep the fallback.
  if (mq.addEventListener) mq.addEventListener('change', onChange);
  else mq.addListener(onChange);
  return () => {
    if (mq.removeEventListener) mq.removeEventListener('change', onChange);
    else mq.removeListener(onChange);
  };
}

const getNarrowSnapshot = () => narrowMediaQuery()?.matches ?? false;

// useSyncExternalStore rather than useState+useEffect: matchMedia IS an
// external store, and reading it in an effect meant a first paint at the wrong
// layout plus a setState-in-effect cascade (the lint rule that flagged it is
// right — on a phone that extra frame is a visible flash of the sidebar).
function useIsNarrow() {
  return useSyncExternalStore(subscribeNarrow, getNarrowSnapshot, () => false);
}

function BackChevron() {
  return (
    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M15 18l-6-6 6-6" />
    </svg>
  );
}

function clampNav(width, total) {
  const max = Math.max(NAV_MIN, total - CONTENT_MIN - DIVIDER_W);
  return Math.min(Math.max(width, NAV_MIN), max);
}

// Draggable separator between nav and body. Pointer capture keeps the drag
// alive over app iframes (which otherwise swallow pointermove). Width is not
// persisted: it resets when Settings reopens. Re-clamps on container resize.
function NavDivider({ width, onWidth, container }) {
  useEffect(() => {
    if (!container || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => {
      const total = container.getBoundingClientRect().width;
      if (total > 0) onWidth((w) => clampNav(w, total));
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [container, onWidth]);

  const onPointerDown = (e) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture?.(e.pointerId);
    const move = (ev) => {
      const rect = container?.getBoundingClientRect();
      if (!rect) return;
      onWidth(clampNav(ev.clientX - rect.left, rect.width));
    };
    const up = (ev) => {
      el.releasePointerCapture?.(ev.pointerId);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const onKeyDown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const total = container?.getBoundingClientRect().width || 0;
    const delta = e.key === 'ArrowLeft' ? -16 : 16;
    onWidth((w) => (total ? clampNav(w + delta, total) : Math.max(NAV_MIN, w + delta)));
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize settings menu"
      aria-valuenow={Math.round(width)}
      aria-valuemin={NAV_MIN}
      tabIndex={0}
      data-testid="settings-divider"
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      className="w-1 shrink-0 cursor-col-resize bg-[var(--color-border)] hover:bg-[var(--color-accent)]/50 focus:bg-[var(--color-accent)]/50 outline-none touch-none"
    />
  );
}

// initialTarget: optional {selection: {group, key}, nonce} — a caller (e.g.
// VpnNav's "Open VPN settings") wants to land directly on a section instead
// of the default. `nonce` matters because this component mounts once per
// window open/close cycle: re-clicking the same target while the window is
// already open changes the nonce even though `selection` itself is
// identical, which is what makes the effect below fire again.
export default function SettingsPanelNew({ initialTarget } = {}) {
  const [expanded, setExpanded] = useState({ general: true, apps: true, desktop: true });
  const [rawSelection, setSelection] = useState(() => initialTarget?.selection || DEFAULT_SELECTION);
  const [apps, setApps] = useState([]);
  const [appsLoaded, setAppsLoaded] = useState(false);
  const [navWidth, setNavWidth] = useState(NAV_DEFAULT);
  const [containerEl, setContainerEl] = useState(null);
  const [appsError, setAppsError] = useState(null);
  // undefined = probe pending, null = no desktop bridge, object = AW Desktop answered.
  const [desktop, setDesktop] = useState(undefined);
  const [query, setQuery] = useState('');
  const isNarrow = useIsNarrow();
  // Only consulted on the narrow path. The wide layout renders nav and content
  // side by side and ignores this entirely, so desktop behaviour is unchanged.
  // Starts false so the phone opens on the menu rather than dropping the user
  // straight into Users with no visible way back to the section list — unless
  // a deep-link target was given, which should jump straight to its content.
  const [detailOpen, setDetailOpen] = useState(() => !!initialTarget?.selection);

  // Re-navigate on a fresh target even if this component was already mounted
  // (window was open in the background) — the mount-time useState above only
  // covers the first-open case.
  useEffect(() => {
    if (!initialTarget) return;
    setSelection(initialTarget.selection || DEFAULT_SELECTION);
    setDetailOpen(!!initialTarget.selection);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTarget?.nonce]);

  useEffect(() => {
    let alive = true;
    const load = () => listInstalledApps()
      .then((d) => { if (alive) { setApps((d || []).filter((a) => a.has_config)); setAppsError(null); setAppsLoaded(true); } })
      .catch((e) => { if (alive) setAppsError(String(e.message || e)); });
    load();
    // Install/uninstall/update elsewhere re-lists the Apps group in place.
    const unwatch = watchAppsList(load);
    return () => { alive = false; unwatch(); };
  }, []);

  useEffect(() => {
    let alive = true;
    probeDesktop().then((d) => { if (alive) setDesktop(d || null); });
    return () => { alive = false; };
  }, []);

  const toggleGroup = (g) => setExpanded((prev) => ({ ...prev, [g]: !prev[g] }));

  // One entry point for both layouts: wide ignores detailOpen, narrow uses it
  // to swap the list out for the section.
  const select = (group, key) => {
    setSelection({ group, key });
    setDetailOpen(true);
  };

  // Valid-or-About: a removed topic, an uninstalled app or junk opens About.
  const selection = useMemo(
    () => resolveSelection(rawSelection, GENERAL_KEYS, apps, appsLoaded, desktop),
    [rawSelection, apps, appsLoaded, desktop]
  );

  const selectedApp = useMemo(
    () => (selection.group === 'apps' ? apps.find((a) => a.slug === selection.key) : null),
    [selection, apps]
  );
  // The AW Desktop row exists only once the probe answered; a pending probe still resolves the selection (below).
  const allSections = useMemo(
    () => (desktop ? [ABOUT_SECTION, DESKTOP_DISK_SECTION, DESKTOP_PERMISSIONS_SECTION, ...GENERAL_SECTIONS] : [ABOUT_SECTION, ...GENERAL_SECTIONS]),
    [desktop]
  );
  const selectedSection = useMemo(
    () => (selection.group === 'general'
      ? (selection.key === DESKTOP_DISK_KEY ? DESKTOP_DISK_SECTION : selection.key === DESKTOP_PERMISSIONS_KEY ? DESKTOP_PERMISSIONS_SECTION : allSections.find((s) => s.key === selection.key))
      : null),
    [selection, allSections]
  );

  // Nav rows get taller on narrow — a 1.5-unit row is a fine mouse target and a
  // poor thumb one, and this list is the only way to reach anything here.
  const rowPad = isNarrow ? 'py-3' : 'py-1.5';
  const rowText = isNarrow ? 'text-[15px]' : 'text-[13px]';

  // base/fullHay depend only on the sections (a module constant) and the
  // fetched apps, so this only recomputes when the app list changes — not on
  // every keystroke. Match provenance (the "Matches X" hint) is query-
  // dependent and computed below, per keystroke, against this index.
  const settingsIndex = useMemo(() => buildSettingsIndex(allSections, apps), [allSections, apps]);

  const searching = query.trim().length > 0;

  // Guards A14: an empty query must never be treated as "filter to nothing".
  // matchSettingsEntry() itself already returns matches:false for an empty
  // query, but `searching` is the single flag every filter below checks, so
  // there's exactly one place that can get this wrong.
  const matchHints = useMemo(() => {
    const map = new Map();
    if (!searching) return map;
    for (const entry of settingsIndex) {
      const result = matchSettingsEntry(entry, query);
      if (result.matches) map.set(`${entry.group}:${entry.key}`, result.hint);
    }
    return map;
  }, [settingsIndex, query, searching]);

  const visibleSections = searching
    ? GENERAL_SECTIONS.filter((s) => matchHints.has(`general:${s.key}`))
    : GENERAL_SECTIONS;
  const aboutVisible = !searching || matchHints.has('general:about');
  const desktopVisible = !!desktop && (!searching || matchHints.has(`general:${DESKTOP_DISK_KEY}`) || matchHints.has(`general:${DESKTOP_PERMISSIONS_KEY}`));
  const visibleApps = searching ? apps.filter((a) => matchHints.has(`apps:${a.slug}`)) : apps;

  // Auto-expand both groups while searching so a match is never hidden behind
  // a collapsed header — and never write this into `expanded` itself, or
  // clearing the query would leave whatever collapse state search forced
  // instead of restoring what the user had before (A12). toggleGroup keeps
  // writing `expanded` directly, untouched by search.
  const effectiveExpanded = searching ? { general: true, apps: true, desktop: true } : expanded;

  const noResults = searching && !aboutVisible && !desktopVisible && visibleSections.length === 0 && visibleApps.length === 0;

  const nav = (
    <div
      className={
        isNarrow
          ? 'w-full h-full flex flex-col bg-[var(--color-bg-primary)]'
          : 'shrink-0 bg-[var(--color-bg-header)] flex flex-col'
      }
      style={isNarrow ? undefined : { width: navWidth }}
    >
      <div className="shrink-0 p-2 border-b border-[var(--color-border)]">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search settings…"
          aria-label="Search settings"
          className="w-full bg-[var(--color-bg-secondary)] text-xs text-[var(--color-text-primary)] border border-[var(--color-border)] rounded px-2 py-1.5 outline-none focus:border-[var(--color-accent)]"
        />
      </div>
      <div className="flex-1 overflow-y-auto py-2">
        {aboutVisible && (
          <button
            onClick={() => select('general', 'about')}
            className={`w-full flex items-center gap-2 px-3 ${rowPad} ${rowText} font-medium text-left transition-colors ${
              !isNarrow && selection.group === 'general' && selection.key === 'about'
                ? 'bg-[var(--color-accent)]/15 text-[var(--color-accent)]'
                : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-white/5 active:bg-white/10'
            }`}
          >
            <span className="flex-1 truncate">{ABOUT_SECTION.label}</span>
            {searching && matchHints.get('general:about') && (
              <span data-testid="settings-search-hint" className="text-[9px] italic text-[var(--color-text-muted)] shrink-0">
                {matchHints.get('general:about')}
              </span>
            )}
            {isNarrow && <span className="text-[var(--color-text-muted)] shrink-0 rotate-180"><BackChevron /></span>}
          </button>
        )}

        {desktopVisible && (
          <div className="mb-1" data-testid="desktop-group">
            <button
              onClick={() => toggleGroup('desktop')}
              aria-expanded={effectiveExpanded.desktop}
              className="w-full flex items-center gap-1.5 px-3 py-1.5 text-[11px] uppercase tracking-wider font-semibold text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
            >
              <ChevronDown open={effectiveExpanded.desktop} />
              AW Desktop
            </button>
            {effectiveExpanded.desktop && [DESKTOP_DISK_SECTION, DESKTOP_PERMISSIONS_SECTION].map((sec) => (
              <button
                key={sec.key}
                onClick={() => select('general', sec.key)}
                className={`w-full flex items-center gap-2 pl-7 pr-3 ${rowPad} ${rowText} text-left transition-colors ${
                  !isNarrow && selection.group === 'general' && selection.key === sec.key
                    ? 'bg-[var(--color-accent)]/15 text-[var(--color-accent)]'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-white/5 active:bg-white/10'
                }`}
              >
                <span className="flex-1 truncate">{sec.label}</span>
                {searching && matchHints.get(`general:${sec.key}`) && (
                  <span data-testid="settings-search-hint" className="text-[9px] italic text-[var(--color-text-muted)] shrink-0">
                    {matchHints.get(`general:${sec.key}`)}
                  </span>
                )}
                {isNarrow && <span className="text-[var(--color-text-muted)] shrink-0 rotate-180"><BackChevron /></span>}
              </button>
            ))}
          </div>
        )}

        {/* General group — hidden entirely (not just collapsed) when a search
            is active and nothing in it matches (A10). */}
        {(!searching || visibleSections.length > 0) && (
          <div className="mb-1">
            <button
              onClick={() => toggleGroup('general')}
              className="w-full flex items-center gap-1.5 px-3 py-1.5 text-[11px] uppercase tracking-wider font-semibold text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
            >
              <ChevronDown open={effectiveExpanded.general} />
              General
            </button>
            {effectiveExpanded.general && (
              <div>
                {visibleSections.map((s) => (
                  <button
                    key={s.key}
                    onClick={() => select('general', s.key)}
                    className={`w-full flex items-center gap-2 pl-7 pr-3 ${rowPad} ${rowText} text-left transition-colors ${
                      !isNarrow && selection.group === 'general' && selection.key === s.key
                        ? 'bg-[var(--color-accent)]/15 text-[var(--color-accent)]'
                        : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-white/5 active:bg-white/10'
                    }`}
                  >
                    <span className="flex-1 truncate">{s.label}</span>
                    {searching && matchHints.get(`general:${s.key}`) && (
                      <span data-testid="settings-search-hint" className="text-[9px] italic text-[var(--color-text-muted)] shrink-0">
                        {matchHints.get(`general:${s.key}`)}
                      </span>
                    )}
                    {isNarrow && <span className="text-[var(--color-text-muted)] shrink-0 rotate-180"><BackChevron /></span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Apps group — same hide-entirely-on-zero-match rule as General. */}
        {(!searching || visibleApps.length > 0) && (
          <div>
            <button
              onClick={() => toggleGroup('apps')}
              className="w-full flex items-center gap-1.5 px-3 py-1.5 text-[11px] uppercase tracking-wider font-semibold text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
            >
              <ChevronDown open={effectiveExpanded.apps} />
              Apps
              {visibleApps.length > 0 && <span className="ml-auto text-[10px] normal-case font-normal">{visibleApps.length}</span>}
            </button>
            {effectiveExpanded.apps && (
              <div>
                {appsError && (
                  <div className="mx-3 my-1 px-2 py-1 text-[11px] rounded bg-[var(--color-danger)]/10 text-[var(--color-danger)]">
                    {appsError}
                  </div>
                )}
                {visibleApps.length === 0 && !appsError && (
                  <div className="pl-7 pr-3 py-2 text-[12px] text-[var(--color-text-muted)] italic">
                    No apps with settings.
                  </div>
                )}
                {visibleApps.map((a) => (
                  <button
                    key={a.slug}
                    onClick={() => select('apps', a.slug)}
                    className={`w-full flex items-center gap-2 pl-7 pr-3 ${rowPad} ${rowText} text-left transition-colors ${
                      !isNarrow && selection.group === 'apps' && selection.key === a.slug
                        ? 'bg-[var(--color-accent)]/15 text-[var(--color-accent)]'
                        : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-white/5 active:bg-white/10'
                    }`}
                  >
                    <AppIcon icon={a.icon} label={a.name} size={isNarrow ? 16 : 13} />
                    <span className="flex-1 truncate">{a.name}</span>
                    {searching && matchHints.get(`apps:${a.slug}`) && (
                      <span data-testid="settings-search-hint" className="text-[9px] italic text-[var(--color-text-muted)] shrink-0">
                        {matchHints.get(`apps:${a.slug}`)}
                      </span>
                    )}
                    {isNarrow && <span className="text-[var(--color-text-muted)] shrink-0 rotate-180"><BackChevron /></span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {noResults && (
          <div className="px-3 py-6 text-center text-[12px] text-[var(--color-text-muted)]">
            No settings match "{query.trim()}".
          </div>
        )}
      </div>
    </div>
  );

  const content = (
    <div className="flex-1 min-w-0 overflow-y-auto p-4">
        {/* Keyed by selection so switching sections remounts a fresh boundary —
            a crashed section stays contained to itself and the sidebar (outside
            this boundary) still lets the user reach every other section. */}
        <ErrorBoundary
          key={`${selection.group}:${selection.key}`}
          label={selectedSection?.label || selectedApp?.name || 'Settings section'}
          fallback={
            <div className="flex flex-col items-center justify-center h-full text-center px-6">
              <p className="text-sm text-[var(--color-danger)]">
                {selectedSection?.label || selectedApp?.name || 'This section'} crashed and
                couldn't be displayed. The rest of Settings still works — pick another section
                {isNarrow ? ' from the list behind Back.' : ' on the left.'}
              </p>
            </div>
          }
        >
          {selection.group === 'general' && selectedSection && (
            (selectedSection.key === 'users' && <UsersTab />) ||
            (selectedSection.key === 'integrations' && <IntegrationsTab />) ||
            (selectedSection.key === 'marketplace' && <MarketplaceTab />) ||
            (selectedSection.key === 'networking' && <NetworkingTab />) ||
            (selectedSection.key === 'vpn' && <VpnsTab />) ||
            (selectedSection.key === 'remote-hosts' && (
              <RemoteHostsTab onNavigateToNetworking={() => select('general', 'networking')} />
            )) ||
            (selectedSection.key === 'observability' && <ObservabilityTab />) ||
            (selectedSection.key === 'skills' && <SkillsSection />) ||
            (selectedSection.key === 'about' && <AboutTab />) ||
            (selectedSection.key === DESKTOP_DISK_KEY && (desktop ? <DesktopTab /> : <p className="p-4 text-sm opacity-70">Loading…</p>)) ||
            (selectedSection.key === DESKTOP_PERMISSIONS_KEY && (desktop ? <DesktopPermissionsTab /> : <p className="p-4 text-sm opacity-70">Loading…</p>)) ||
            (selectedSection.key === 'aw' && <AwConfigTab />) ||
            (selectedSection.key === 'tcp-proxy' && <TcpProxyTab />) ||
            (selectedSection.key === 'workspace-vpn' && <VpnTab />) ||
            (selectedSection.key === 'local-dns' && <LocalDnsTab />) ||
            (selectedSection.key === 'backup' && <BackupTab />) ||
            (selectedSection.key === 'legacy-settings' && <LegacySettingsTab onNavigate={select} />)
          )}
          {selection.group === 'apps' && selectedApp && (
            // max-w-lg (512px) used to cap this no matter how wide the window
            // got, so resizing did nothing and every app panel scrolled inside a
            // narrow column. `max-w-4xl` still keeps form text at a readable
            // measure; `h-full min-h-0` is what lets a declarative panel's
            // iframe grow with the window instead of sitting at its 320px floor
            // while the pane scrolls around it (see .appcfg-appwindow in
            // index.css). `min-h-full` not `h-full`: a panel plus a long schema
            // form can exceed the pane, and capping it there squeezed the panel
            // to a few px instead of letting the pane scroll.
            <div className="flex flex-col min-h-full max-w-4xl">
              <h3 className="text-sm font-semibold text-[var(--color-text-primary)] mb-1">{selectedApp.name}</h3>
              <p className="text-[11px] text-[var(--color-text-muted)] mb-3">{selectedApp.slug} · v{selectedApp.version}</p>
              <AppConfigBody app={selectedApp} />
            </div>
          )}
          {selection.group === 'apps' && !selectedApp && apps.length > 0 && (
            <div className="flex items-center justify-center h-full text-sm text-[var(--color-text-muted)]">
              {isNarrow ? 'Pick an app from the list.' : 'Select an app on the left.'}
            </div>
          )}
        </ErrorBoundary>
    </div>
  );

  // Wide: nav and content side by side — the original layout, untouched.
  if (!isNarrow) {
    return (
      <div ref={setContainerEl} className="h-full flex bg-[var(--color-bg-primary)] overflow-hidden">
        {nav}
        <NavDivider width={navWidth} onWidth={setNavWidth} container={containerEl} />
        {content}
      </div>
    );
  }

  // Narrow: one column. The list IS the screen until a section is picked, then
  // the section is, with a back row to return. No fixed-width sidebar competing
  // for a 390px viewport, so nothing needs horizontal panning.
  const currentLabel = selectedSection?.label || selectedApp?.name || 'Settings';

  return (
    <div className="h-full flex flex-col bg-[var(--color-bg-primary)] overflow-hidden">
      {!detailOpen ? nav : (
        <>
          <button
            type="button"
            onClick={() => setDetailOpen(false)}
            // Explicit label: the visible crumb is three separate spans, and
            // the computed name for those differs between jsdom ("Settings/X")
            // and a real browser ("Settings / X") — which made the same test
            // pass in Playwright and fail in vitest. Naming it outright also
            // reads better than a path when it's announced aloud.
            aria-label={`Back to Settings — ${currentLabel}`}
            className="shrink-0 flex items-center gap-1.5 px-3 py-3 border-b border-[var(--color-border)] bg-[var(--color-bg-header)] text-[var(--color-text-primary)] text-[14px] font-medium active:bg-white/10"
          >
            <BackChevron />
            <span className="text-[var(--color-text-muted)]">Settings</span>
            <span className="text-[var(--color-text-muted)]">/</span>
            <span className="truncate">{currentLabel}</span>
          </button>
          {content}
        </>
      )}
    </div>
  );
}
