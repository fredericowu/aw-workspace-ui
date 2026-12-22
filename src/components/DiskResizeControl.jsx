// Settings > AW Desktop > Workspace machine > disk size (AW Desktop). Says so when the desktop bridge has no disk route.
// Grow and (where the bridge reports shrink_supported) shrink, plus the previous disk a shrink keeps.
// Every mutating call sits behind an explicit confirmation; a shrink has its own dialog with a tick box.
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchDiskInfo, requestDiskResize, requestPreviousDisk } from '../lib/aboutApi';

const POLL_MS = 3000;
const GIB = 1024 ** 3;
const HOST_RESERVE_GIB = 10; // mirrors DISK_GROW_HOST_RESERVE_BYTES in AW Desktop; the bridge still has the last word
const PHASE_TEXT = {
  checking: 'Checking…',
  saving_images: 'Saving the downloaded images…',
  stopping: 'Stopping the workspace and resizing the disk…',
  building: 'Building the smaller disk…',
  loading_images: 'Putting the images back…',
  starting: 'Starting the workspace again…',
  resizing: 'Resizing the disk…',
};
const VERB = { grow: 'Growing', shrink: 'Shrinking', restore: 'Restoring', delete: 'Deleting' };

const fmtGiB = (bytes) => `${(bytes / GIB).toFixed(1)} GiB`;
const VOLUME_BLOCKER = /^The volume "([^"]+)" would be lost by a shrink\.$/;
const shortId = (id) => (id.length > 16 && /^[0-9a-f]+$/i.test(id) ? `${id.slice(0, 12)}…` : id);

// The bridge reports one sentence per blocker, one per volume. Fold the volume ones into a count and a short list.
export function groupBlockers(blockers) {
  const volumes = [];
  const other = [];
  for (const b of blockers || []) {
    const m = VOLUME_BLOCKER.exec(b);
    if (m) volumes.push(m[1]); else other.push(b);
  }
  return { volumes, other };
}

function UsageBar({ info }) {
  const total = Number.isFinite(info.fs_bytes) && info.fs_bytes > 0 ? info.fs_bytes : (info.current_gib || 0) * GIB;
  const used = Number.isFinite(info.used_bytes) ? info.used_bytes : null;
  if (!total) return <p data-testid="disk-current">Disk size: unknown.</p>;
  if (used === null) return <p data-testid="disk-current">Disk size: {info.current_gib} GiB (usage unknown).</p>;
  const pct = Math.min(100, Math.round((used / total) * 100));
  const free = Math.max(0, total - used);
  const color = pct >= 95 ? 'var(--color-danger, #ef4444)' : pct >= 85 ? '#f59e0b' : 'var(--color-accent, #3b82f6)';
  return (
    <div data-testid="disk-usage">
      <div className="flex justify-between mb-1">
        <span data-testid="disk-current"><strong>{fmtGiB(used)}</strong> used of <strong>{info.current_gib} GiB</strong></span>
        <span>{pct}%</span>
      </div>
      <div className="h-3 rounded bg-white/10 overflow-hidden" role="progressbar" aria-label="Disk used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <div className="h-full" style={{ width: `${pct}%`, background: color }} />
      </div>
      <div className="flex justify-between mt-1 text-xs opacity-70">
        <span>Used {fmtGiB(used)}</span><span>Free {fmtGiB(free)}</span><span>Total {info.current_gib} GiB</span>
      </div>
      {pct >= 85 && <p className="mt-1 text-xs" role="note">The disk is nearly full. Make it bigger below to install or download more.</p>}
    </div>
  );
}

function sizeBounds(info) {
  const cur = info.current_gib;
  const byHost = Number.isFinite(info.host_free_bytes) ? cur + Math.floor(info.host_free_bytes / GIB) - HOST_RESERVE_GIB : cur;
  const max = Math.min(info.max_gib || 2048, byHost);
  const min = info.shrink_supported ? Math.max(info.min_gib || 1, 1) : cur + 1;
  return { min, max };
}

export default function DiskResizeControl({ wrap = (c) => c }) {
  const [info, setInfo] = useState(undefined); // undefined loading, null no bridge, object
  const [open, setOpen] = useState(false); // the confirm step of a resize
  const [size, setSize] = useState(null);
  const [ticked, setTicked] = useState(false);
  const [prevAction, setPrevAction] = useState(null); // "restore" | "delete": the previous-disk confirm that is open
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unsure, setUnsure] = useState(false); // POST response lost: outcome unknown until the status is read
  const [resized, setResized] = useState(''); // resize completed but the response was lost, status already idle
  const alive = useRef(true);

  const load = useCallback(async () => {
    const next = await fetchDiskInfo();
    // A resize in flight keeps its last good view: a stray non-JSON reply while the workspace restarts is not "no route".
    if (alive.current && next !== undefined) setInfo((cur) => (next === null && cur?.status?.state === 'running' ? cur : next));
    return next;
  }, []);

  useEffect(() => {
    alive.current = true;
    load();
    return () => { alive.current = false; };
  }, [load]);

  const running = info?.status?.state === 'running';
  // While a resize runs the workspace is down for a while: keep asking, tolerate failed polls.
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [running, load]);

  if (info === null) {
    return wrap(<p className="text-sm opacity-70" data-testid="disk-no-route">Disk settings are not available in this version of AW Desktop. Update the app to use them.</p>);
  }
  if (!info) return null;
  const st = info.status || { state: 'idle' };
  const options = info.options_gib || [];
  const unsupported = info.grow_supported === false; // Windows/WSL: the disk size is not enforced
  const previous = info.previous_disk || null;
  const { min, max } = sizeBounds(info);
  const shrinking = Number.isFinite(size) && size < info.current_gib;
  const sizeOk = Number.isInteger(size) && size >= min && size <= max && size !== info.current_gib;
  const canResize = options.length > 0 || max > info.current_gib || (info.shrink_supported && max >= min && max > 0);

  // After a lost POST: only affirmative evidence about THIS attempt counts. A terminal result left over from an
  // earlier resize, or an idle snapshot taken while Desktop is still preflighting, proves nothing.
  const reconcile = async (prior, before, wasShrink) => {
    const now = await fetchDiskInfo();
    setBusy(false);
    if (!alive.current) return true;
    const state = now?.status?.state;
    const same = (s) => s.state === prior.state && s.target_gib === prior.target_gib && s.message === prior.message;
    const mine = state === 'running' || ((state === 'done' || state === 'failed') && now.status.target_gib === size && !same(now.status));
    if (mine) { setOpen(false); setInfo(now); return true; }
    const moved = Number.isFinite(now?.current_gib) && (wasShrink ? now.current_gib < before : now.current_gib > before);
    if (state === 'idle' && moved) {
      setOpen(false); setInfo(now);
      setResized(`The disk is now ${now.current_gib} GiB.`);
      return true;
    }
    return false;
  };

  const start = async () => {
    setBusy(true);
    setError('');
    const wasShrink = shrinking;
    const r = await requestDiskResize(size, { shrink: wasShrink });
    if (r.status === 0 || r.status >= 500) {
      const ok = await reconcile(info.status || { state: 'idle' }, info.current_gib, wasShrink);
      if (ok) return;
      setUnsure(true);
      setError(`AW Desktop did not answer, so it is unknown whether the ${wasShrink ? 'shrink' : 'grow'} started. Reopen this tab to check before trying again.`);
      return;
    }
    setBusy(false);
    if (r.status === 202) {
      setOpen(false);
      setInfo({ ...info, status: { state: 'running', operation: wasShrink ? 'shrink' : 'grow', phase: 'checking', target_gib: size } });
      return;
    }
    setError(r.body?.message || `HTTP ${r.status}`);
  };

  const runPrevious = async (action) => {
    setBusy(true);
    setError('');
    const r = await requestPreviousDisk(action);
    setBusy(false);
    if (r.status === 202) {
      setPrevAction(null);
      setInfo({ ...info, status: { state: 'running', operation: action, phase: 'checking' } });
      return;
    }
    if (r.status === 0 || r.status >= 500) {
      setError('AW Desktop did not answer, so it is unknown whether this started. Reopen this tab to check before trying again.');
      setUnsure(true);
      return;
    }
    setError(r.body?.message || `HTTP ${r.status}`);
  };

  if (unsupported) {
    return wrap(
      <p className="text-sm opacity-70" data-testid="disk-unsupported">
        {info.grow_unsupported_reason || 'Resizing the disk is not available on this computer.'}
      </p>,
    );
  }

  if (running) {
    const op = st.operation || 'grow';
    const minutes = op === 'shrink' ? '5 to 15 minutes' : '1 to 3 minutes';
    const what = op === 'restore' || op === 'delete' ? 'the previous disk' : `the disk${st.target_gib ? ` to ${st.target_gib} GiB` : ''}`;
    return wrap(
      <div className="text-sm" role="status" data-testid="disk-progress">
        {VERB[op] || 'Resizing'} {what}. {PHASE_TEXT[st.phase] || 'Working…'} This takes {minutes} and the workspace page may reconnect.
      </div>,
    );
  }

  const openForm = (g) => { setSize(g); setTicked(false); setError(''); setOpen(false); };
  const suggestions = options.slice(0, 4);
  const typed = Number.isFinite(size);
  const blockedShrink = typed && shrinking && !info.shrink_supported;
  const { volumes, other } = groupBlockers(info.shrink_blockers);
  const blockerCount = volumes.length + other.length;
  const verb = shrinking ? 'Shrink' : 'Grow';

  return wrap(
    <div className="text-sm" data-testid="disk-resize">
      <UsageBar info={info} />
      {resized && st.state === 'idle' && <p className="mt-2" role="status">{resized}</p>}
      {st.state === 'done' && <p className="mt-2" role="status">{st.message || `The disk is now ${st.target_gib} GiB.`}</p>}
      {st.state === 'failed' && <p className="mt-2" role="alert">Could not resize the disk: {st.message}</p>}

      <div className="mt-4 p-3 border rounded" data-testid="disk-size-form">
        <label className="block font-medium" htmlFor="disk-size-input">New disk size (GiB)</label>
        <div className="flex items-center gap-2 mt-1">
          <input id="disk-size-input" type="number" step="1" min={min} max={max} placeholder={String(options[0] ?? info.current_gib + 1)} value={typed ? size : ''}
            aria-label="Disk size in GiB" className="w-28 px-2 py-1 rounded border bg-transparent"
            onChange={(e) => { setSize(e.target.value === '' ? null : Number(e.target.value)); setTicked(false); setOpen(false); setError(''); }} />
          <span className="opacity-70">GiB · now {info.current_gib}</span>
        </div>
        {suggestions.length > 0 && (
          <div className="mt-2 flex gap-2 flex-wrap" data-testid="disk-suggestions">
            {suggestions.map((g) => (
              <button key={g} type="button" className="px-2 py-0.5 rounded border" onClick={() => openForm(g)}>{g} GiB</button>
            ))}
          </div>
        )}
        <p className="mt-1 text-xs opacity-70">Bigger than now grows the disk; smaller shrinks it.{Number.isFinite(max) && max > info.current_gib ? ` Up to ${max} GiB fits on this computer.` : ''}</p>
        {typed && !sizeOk && size !== info.current_gib && !blockedShrink && (
          <p className="mt-1" role="alert">Pick a size from {min} to {max} GiB.</p>
        )}
        {blockedShrink && (
          <p className="mt-1" role="alert" data-testid="shrink-reason">
            Shrinking is not available right now{info.shrink_unsupported_reason && info.shrink_unsupported_reason !== 'Shrinking is not available right now.' ? `: ${info.shrink_unsupported_reason}` : ''}. See the details below.
          </p>
        )}
        {!canResize && <p className="mt-1 opacity-70">No larger size fits in the free space on this computer.</p>}
        {!open && (
          <button className="mt-2 px-3 py-1 rounded border font-medium" disabled={!typed || !sizeOk || busy || unsure}
            onClick={() => { setError(''); setTicked(false); setOpen(true); }}>
            {typed && sizeOk ? `${verb} to ${size} GiB` : 'Enter a new size'}
          </button>
        )}
        {open && typed && sizeOk && (
          <div role="dialog" aria-label={shrinking ? 'Confirm shrink disk' : 'Confirm grow disk'} className="mt-2 text-left">
            {shrinking ? (
              <div data-testid="shrink-warning">
                <p>
                  Now {info.current_gib} GiB. Shrinking takes about 5 to 15 minutes and the workspace is down meanwhile. Your data is kept.
                  Apps are recreated and their images are downloaded again. Changes made by hand inside an app container are not carried over.
                  The old disk is kept until you delete it.
                </p>
                <label className="block mt-1">
                  <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} /> I understand and want to shrink the disk
                </label>
              </div>
            ) : (
              <p>
                Now {info.current_gib} GiB. The workspace restarts: terminals and running agent sessions are interrupted and
                the page is unavailable for about 1 to 3 minutes. Your data is kept.
              </p>
            )}
            {error && <p role="alert" className="mt-2">{error}</p>}
            <button className="mt-2 mr-2 px-3 py-1 rounded border font-medium" disabled={busy || unsure || (shrinking && !ticked)} onClick={start}>
              {busy ? 'Starting…' : `${verb} to ${size} GiB and restart workspace`}
            </button>
            <button className="mt-2 px-3 py-1 rounded border" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        )}
        {!open && !prevAction && error && <p role="alert" className="mt-2">{error}</p>}
      </div>

      {info.shrink_supported === false && blockerCount > 0 && (
        <details className="mt-3 opacity-80" data-testid="shrink-blockers">
          <summary className="cursor-pointer">Why can't I make the disk smaller? ({blockerCount} {blockerCount === 1 ? 'reason' : 'reasons'})</summary>
          <ul className="list-disc ml-5 mt-1">
            {other.map((b) => <li key={b}>{b}</li>)}
            {volumes.length > 0 && (
              <li>
                {volumes.length} data {volumes.length === 1 ? 'volume' : 'volumes'} created by your apps would be lost by a shrink.
                Growing is not affected.
                <ul className="list-disc ml-5 font-mono text-xs break-all">
                  {volumes.map((v) => <li key={v} title={v}>{shortId(v)}</li>)}
                </ul>
              </li>
            )}
          </ul>
        </details>
      )}
      {info.shrink_supported === false && blockerCount === 0 && info.shrink_unsupported_reason && (
        <p className="mt-3 opacity-70" data-testid="shrink-reason-note">{info.shrink_unsupported_reason}</p>
      )}
      {previous && (
        <div className="mt-3 p-3 border rounded" data-testid="previous-disk">
          <p>Previous disk kept: {previous.size_gib ?? 'unknown'} GiB{Number.isFinite(previous.bytes_on_host) ? `, using ${(previous.bytes_on_host / GIB).toFixed(1)} GiB on this computer` : ''}.</p>
          {!prevAction && (
            <div className="mt-1">
              <button className="mr-2 px-3 py-1 rounded border" onClick={() => { setError(''); setPrevAction('restore'); }}>Restore</button>
              <button className="px-3 py-1 rounded border" onClick={() => { setError(''); setPrevAction('delete'); }}>Delete</button>
            </div>
          )}
          {prevAction && (
            <div role="dialog" aria-label={prevAction === 'restore' ? 'Confirm restore previous disk' : 'Confirm delete previous disk'} className="mt-2">
              <p>
                {prevAction === 'restore'
                  ? 'The workspace goes back to the previous disk and restarts. Anything done since the shrink is not on that disk. The current disk is kept in its place.'
                  : 'The previous disk is removed from this computer and the space is freed. This cannot be undone.'}
              </p>
              {error && <p role="alert">{error}</p>}
              <button className="mt-1 mr-2 px-3 py-1 rounded border" disabled={busy || unsure} onClick={() => runPrevious(prevAction)}>
                {prevAction === 'restore' ? 'Restore previous disk and restart workspace' : 'Delete previous disk'}
              </button>
              <button className="mt-1 px-3 py-1 rounded border" disabled={busy} onClick={() => setPrevAction(null)}>Cancel</button>
            </div>
          )}
        </div>
      )}
    </div>,
  );
}
