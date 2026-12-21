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
};
const VERB = { grow: 'Growing', shrink: 'Shrinking', restore: 'Restoring', delete: 'Deleting' };

function sizeBounds(info) {
  const cur = info.current_gib;
  const byHost = Number.isFinite(info.host_free_bytes) ? cur + Math.floor(info.host_free_bytes / GIB) - HOST_RESERVE_GIB : cur;
  const max = Math.min(info.max_gib || 2048, byHost);
  const min = info.shrink_supported ? Math.max(info.min_gib || 1, 1) : cur + 1;
  return { min, max };
}

export default function DiskResizeControl({ wrap = (c) => c }) {
  const [info, setInfo] = useState(undefined); // undefined loading, null no bridge, object
  const [open, setOpen] = useState(false);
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
  const canResize = options.length > 0 || (info.shrink_supported && max >= min && max > 0);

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

  const openDialog = () => { setSize(options[0] ?? Math.min(max, info.current_gib + 1)); setTicked(false); setError(''); setOpen(true); };

  return wrap(
    <div className="text-sm" data-testid="disk-resize">
      <p data-testid="disk-current">Current size: {info.current_gib ?? 'unknown'} GiB{Number.isFinite(info.used_bytes) ? `, ${(info.used_bytes / GIB).toFixed(1)} GiB in use` : ''}.</p>
      {resized && st.state === 'idle' && <p role="status">{resized} Reopen this tab to see the new size.</p>}
      {st.state === 'done' && <p role="status">{st.message || `The disk is now ${st.target_gib} GiB.`} Reopen this tab to see the new size.</p>}
      {st.state === 'failed' && <p role="alert">Could not resize the disk: {st.message}</p>}
      {info.shrink_supported === false && info.shrink_unsupported_reason && (
        <p className="opacity-70" data-testid="shrink-reason">{info.shrink_unsupported_reason}</p>
      )}
      {Array.isArray(info.shrink_blockers) && info.shrink_blockers.length > 0 && (
        <ul className="opacity-70 list-disc ml-5" data-testid="shrink-blockers">
          {info.shrink_blockers.map((b) => <li key={b}>{b}</li>)}
        </ul>
      )}
      {!canResize ? (
        <p className="opacity-70">No larger size fits in the free space on this computer.</p>
      ) : (
        <button className="mt-1 px-3 py-1 rounded border" onClick={openDialog}>
          {info.shrink_supported ? 'Resize disk…' : 'Grow disk…'}
        </button>
      )}
      {open && canResize && (
        <div role="dialog" aria-label={shrinking ? 'Confirm shrink disk' : 'Confirm grow disk'} className="mt-2 p-3 border rounded text-left">
          {options.length > 0 && (
            <label className="block">
              New disk size{' '}
              <select value={options.includes(size) ? size : ''} onChange={(e) => { if (e.target.value) { setSize(Number(e.target.value)); setTicked(false); } }} aria-label="New disk size">
                {!options.includes(size) && <option value="">Custom</option>}
                {options.map((g) => <option key={g} value={g}>{g} GiB</option>)}
              </select>
            </label>
          )}
          {info.shrink_supported && (
            <label className="block mt-1">
              Size in GiB{' '}
              <input type="number" step="1" min={min} max={max} value={Number.isFinite(size) ? size : ''} aria-label="Disk size in GiB"
                onChange={(e) => { setSize(e.target.value === '' ? NaN : Number(e.target.value)); setTicked(false); }} />
              <span className="opacity-70"> ({min} to {max})</span>
            </label>
          )}
          {shrinking ? (
            <div className="mt-2" data-testid="shrink-warning">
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
            <p className="mt-2">
              Now {info.current_gib} GiB. The workspace restarts: terminals and running agent sessions are interrupted and
              the page is unavailable for about 1 to 3 minutes. Your data is kept.
              {info.shrink_supported ? '' : ' A disk cannot be made smaller later.'}
            </p>
          )}
          {error && <p role="alert" className="mt-2">{error}</p>}
          <button className="mt-2 mr-2 px-3 py-1 rounded border" disabled={busy || unsure || !sizeOk || (shrinking && !ticked)} onClick={start}>
            {busy ? 'Starting…' : Number.isFinite(size) ? `${shrinking ? 'Shrink' : 'Grow'} to ${size} GiB and restart workspace` : 'Enter a disk size'}
          </button>
          <button className="mt-2 px-3 py-1 rounded border" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
        </div>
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
