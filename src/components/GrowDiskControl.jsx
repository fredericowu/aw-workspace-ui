// Settings > About > Grow disk (AW Desktop, macOS). Renders nothing when the desktop bridge has no disk route.
// The only mutating call sits behind an explicit confirmation that the workspace restarts.
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchDiskInfo, requestDiskGrow } from '../lib/aboutApi';

const POLL_MS = 3000;
const PHASE_TEXT = {
  checking: 'Checking…',
  stopping: 'Stopping the workspace and resizing the disk…',
  starting: 'Starting the workspace again…',
};

export default function GrowDiskControl({ wrap = (c) => c }) {
  const [info, setInfo] = useState(undefined); // undefined loading, null no bridge, object
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unsure, setUnsure] = useState(false); // POST response lost: outcome unknown until the status is read
  const [grown, setGrown] = useState(''); // grow completed but the response was lost, status already idle
  const alive = useRef(true);

  const load = useCallback(async () => {
    const next = await fetchDiskInfo();
    if (alive.current && next !== undefined) setInfo(next);
    return next;
  }, []);

  useEffect(() => {
    alive.current = true;
    load();
    return () => { alive.current = false; };
  }, [load]);

  const running = info?.status?.state === 'running';
  // While a grow runs the workspace is down for a while: keep asking, tolerate failed polls.
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [running, load]);

  if (!info) return null;
  const st = info.status || { state: 'idle' };
  const options = info.options_gib || [];
  const unsupported = info.grow_supported === false; // Windows/WSL: the disk size is not enforced, so there is nothing to grow

  const start = async () => {
    setBusy(true);
    setError('');
    const r = await requestDiskGrow(size);
    if (r.status === 0 || r.status >= 500) {
      // The response was lost or garbled; Desktop may have started, even finished. Read the real state before saying anything.
      const now = await fetchDiskInfo();
      setBusy(false);
      if (!alive.current) return;
      const prior = info.status || { state: 'idle' };
      const state = now?.status?.state;
      const sameAsPrior = (st) => st.state === prior.state && st.target_gib === prior.target_gib && st.message === prior.message;
      // Only affirmative evidence about THIS attempt counts: a terminal result left over from an earlier grow, or an idle
      // snapshot taken while Desktop is still preflighting, proves nothing.
      const mine = state === 'running'
        || ((state === 'done' || state === 'failed') && now.status.target_gib === size && !sameAsPrior(now.status));
      if (mine) {
        setOpen(false);
        setInfo(now);
        return;
      }
      if (state === 'idle' && Number.isFinite(now.current_gib) && now.current_gib > info.current_gib) {
        // Idle but larger than before: the grow completed and its status was already cleared.
        setOpen(false);
        setInfo(now);
        setGrown(`The disk is now ${now.current_gib} GiB.`);
        return;
      }
      // No proof either way (no answer, an old result, an unreadable size, or an idle snapshot that may precede the grow).
      setUnsure(true);
      setError('AW Desktop did not answer, so it is unknown whether the grow started. Reopen this tab to check before trying again.');
      return;
    }
    setBusy(false);
    if (r.status === 202) {
      setOpen(false);
      setInfo({ ...info, status: { state: 'running', phase: 'checking', target_gib: size } });
      return;
    }
    setError(r.body?.message || `HTTP ${r.status}`);
  };

  if (unsupported) {
    return wrap(
      <p className="text-sm opacity-70" data-testid="grow-disk-unsupported">
        {info.grow_unsupported_reason || 'Growing the disk is not available on this computer.'}
      </p>,
    );
  }

  if (running) {
    return wrap(
      <div className="text-sm" role="status" data-testid="grow-disk-progress">
        Growing the disk to {st.target_gib} GiB. {PHASE_TEXT[st.phase] || 'Working…'} This takes 1 to 3 minutes and the workspace page may reconnect.
      </div>,
    );
  }

  return wrap(
    <div className="text-sm" data-testid="grow-disk">
      {grown && st.state === 'idle' && <p role="status">{grown} Reopen this tab to see the new size.</p>}
      {st.state === 'done' && <p role="status">{st.message || `The disk is now ${st.target_gib} GiB.`} Reopen this tab to see the new size.</p>}
      {st.state === 'failed' && <p role="alert">Could not grow the disk: {st.message}</p>}
      {options.length === 0 ? (
        <p className="opacity-70">No larger size fits in the free space on this computer.</p>
      ) : (
        <button className="mt-1 px-3 py-1 rounded border" onClick={() => { setSize(options[0]); setError(''); setOpen(true); }}>Grow disk…</button>
      )}
      {open && options.length > 0 && (
        <div role="dialog" aria-label="Confirm grow disk" className="mt-2 p-3 border rounded text-left">
          <label className="block">
            New disk size{' '}
            <select value={size} onChange={(e) => setSize(Number(e.target.value))} aria-label="New disk size">
              {options.map((g) => <option key={g} value={g}>{g} GiB</option>)}
            </select>
          </label>
          <p className="mt-2">
            Now {info.current_gib} GiB. The workspace restarts: terminals and running agent sessions are interrupted and
            the page is unavailable for about 1 to 3 minutes. Your data is kept. A disk cannot be made smaller later.
          </p>
          {error && <p role="alert" className="mt-2">{error}</p>}
          <button className="mt-2 mr-2 px-3 py-1 rounded border" disabled={busy || unsure} onClick={start}>
            {busy ? 'Starting…' : `Grow to ${size} GiB and restart workspace`}
          </button>
          <button className="mt-2 px-3 py-1 rounded border" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
        </div>
      )}
    </div>,
  );
}
