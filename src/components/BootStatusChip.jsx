import { useEffect, useRef, useState } from 'react';
import { startBootStatus } from '../apps/bootStatus';

// Non-blocking corner chip while core's boot reconcile installs apps.
// pointer-events:none so it can never cover or disable anything.
// A failed pass is NOT a sticky chip: it goes through the regular notification
// stack (TopNotifications, via the `aw-notification` event) so it auto-dismisses
// after 30s and has a close button.
export default function BootStatusChip() {
  const [s, setS] = useState(null);
  const notified = useRef(null);
  useEffect(() => startBootStatus(setS), []);

  useEffect(() => {
    if (s?.phase !== 'failed') return;
    const key = s.boot_id ?? 'failed';
    if (notified.current === key) return; // once per boot pass, not per poll/frame
    notified.current = key;
    window.dispatchEvent(new CustomEvent('aw-notification', {
      detail: {
        level: 'error',
        title: 'Apps setup',
        message: 'Some apps failed to set up. Check Apps for details.',
      },
    }));
  }, [s]);

  let text = null;
  if (s?.phase === 'reconciling' && s.total > 0) {
    text = `Setting up apps ${Math.min(s.loaded ?? 0, s.total)}/${s.total}`;
  }
  if (!text) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="boot-status-chip"
      style={{
        position: 'fixed', right: 12, bottom: 12, zIndex: 2000,
        pointerEvents: 'none', padding: '6px 12px', borderRadius: 999,
        font: '12px system-ui, sans-serif', color: '#e8eaed',
        background: 'rgba(40,44,52,0.92)',
        boxShadow: '0 2px 8px rgba(0,0,0,0.35)',
      }}
    >
      {text}
    </div>
  );
}
