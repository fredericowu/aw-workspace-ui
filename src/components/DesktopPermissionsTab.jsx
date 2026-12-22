// Settings > AW Desktop > Permissions. Reachable only when the desktop loopback bridge answers.
// Shows each macOS access AW Desktop's helper (AWInput) uses as Granted, Missing or Unknown. "Check now" re-reads
// the live status and never prompts. "Request again" re-fires the prompt or opens the matching System Settings
// pane; it never marks anything Granted by itself, only a fresh check does. Only the user can grant access.
import { useCallback, useEffect, useState } from 'react';
import { fetchDesktopPermissions, requestDesktopPermission } from '../lib/aboutApi';

const STATUS = {
  granted: { text: 'Granted', color: 'var(--color-success, #3fb950)' },
  missing: { text: 'Missing', color: 'var(--color-danger, #f85149)' },
  unknown: { text: 'Unknown', color: 'var(--color-text-muted)' },
};

const REQUEST_NOTE = {
  prompted: 'macOS was asked. Allow it in the prompt, then press Check now.',
  opened_settings: 'System Settings is open. Switch it on there, then press Check now.',
};

export default function DesktopPermissionsTab() {
  const [snap, setSnap] = useState(undefined); // undefined = loading, null = no route, object = answered
  const [failed, setFailed] = useState(false);
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState({});
  const [busy, setBusy] = useState(null);

  const check = useCallback(async () => {
    setChecking(true);
    const r = await fetchDesktopPermissions();
    setChecking(false);
    // A failed re-check must not leave the last answer on screen as if it were current.
    if (r === undefined) {
      setFailed(true);
      setSnap((prev) => (prev && Array.isArray(prev.rows) ? { ...prev, rows: prev.rows.map((row) => ({ ...row, status: 'unknown' })) } : prev));
      return;
    }
    setFailed(false);
    setSnap(r);
  }, []);

  useEffect(() => { check(); }, [check]);

  const request = async (key) => {
    setBusy(key);
    const r = await requestDesktopPermission(key);
    setBusy(null);
    const result = r.body && r.body.result;
    setNote((n) => ({ ...n, [key]: r.status === 200 && REQUEST_NOTE[result] ? REQUEST_NOTE[result] : "We couldn't reach the input helper. Try again." }));
  };

  const h2 = { fontSize: 22, fontWeight: 700, letterSpacing: '-.01em', margin: '0 0 4px', color: 'var(--color-text-primary)' };
  const sub = { fontSize: 13.5, margin: '0 0 20px', color: 'var(--color-text-secondary)' };
  const btn = { padding: '6px 12px', borderRadius: 6, border: '1px solid var(--color-border, #444)', fontSize: 13 };

  return (
    <div className="p-6" data-testid="desktop-permissions-tab" style={{ maxWidth: 800 }}>
      <h2 style={h2}>Permissions</h2>
      <p style={sub}>Access macOS has to give AW Desktop's input helper before it can click, type or see the screen for you. Only you can grant it, in System Settings.</p>
      {snap === undefined && !failed && <p style={sub}>Checking…</p>}
      {failed && <p role="alert" style={{ ...sub, color: 'var(--color-danger, #f85149)' }}>We couldn't check just now. Press Check now to try again.</p>}
      {snap === null && <p style={sub}>This version of AW Desktop does not report permissions. Update the app to see them here.</p>}
      {snap && snap.supported === false && snap.reason === 'unsupported_platform' && <p style={sub}>Permissions are only needed on a Mac.</p>}
      {snap && snap.supported === false && snap.reason !== 'unsupported_platform' && <p style={sub}>This build does not include the input helper, so there is nothing to grant.</p>}
      {snap && snap.supported && snap.reason === 'helper_unavailable' && <p style={sub}>The input helper did not answer, so the status below is unknown.</p>}
      {snap && snap.supported && Array.isArray(snap.rows) && snap.rows.map((row) => {
        const st = STATUS[row.status] || STATUS.unknown;
        return (
          <div key={row.key} data-testid={`perm-row-${row.key}`} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 0', borderTop: '1px solid var(--color-border, #333)' }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 600, color: 'var(--color-text-primary)' }}>
                {row.label} <span data-testid={`perm-status-${row.key}`} style={{ color: st.color, fontWeight: 500, marginLeft: 8 }}>{st.text}</span>
              </div>
              <div style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>{row.purpose} Used by: {row.component}.</div>
              {note[row.key] && <div role="status" style={{ fontSize: 13, marginTop: 4, color: 'var(--color-text-secondary)' }}>{note[row.key]}</div>}
            </div>
            <button type="button" style={btn} disabled={busy !== null} onClick={() => request(row.key)}>Request again</button>
          </div>
        );
      })}
      {snap !== null && (
        <div style={{ marginTop: 16 }}>
          <button type="button" style={btn} disabled={checking} onClick={check}>{checking ? 'Checking…' : 'Check now'}</button>
        </div>
      )}
    </div>
  );
}
