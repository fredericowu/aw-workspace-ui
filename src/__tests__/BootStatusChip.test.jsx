// Card 4245bf3b: the "Setting up apps n/m" chip follows core's boot-status.
import { render, screen, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ apiFetch: vi.fn(), socket: { onFrame: null, release: vi.fn() } }));
vi.mock('../auth', async (orig) => ({ ...(await orig()), apiFetch: h.apiFetch, wsUrl: (p) => `ws://t${p}` }));
vi.mock('../hooks/useSharedSocket', () => ({
  createSharedSocket: (o) => { h.socket.onFrame = o.onFrame; return { retain: () => h.socket.release }; },
}));

import BootStatusChip from '../components/BootStatusChip';
import TopNotifications from '../components/TopNotifications';

const ok = (b) => ({ ok: true, status: 200, json: async () => b });
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

beforeEach(() => { vi.useFakeTimers(); h.apiFetch.mockReset(); h.socket.onFrame = null; });
afterEach(() => vi.useRealTimers());

describe('BootStatusChip', () => {
  it('shows counts from the endpoint, follows frames and polls, then disappears on done', async () => {
    h.apiFetch.mockResolvedValue(ok({ phase: 'reconciling', total: 14, loaded: 5 }));
    render(<BootStatusChip />);
    await flush();
    expect(screen.getByTestId('boot-status-chip').textContent).toBe('Setting up apps 5/14');

    act(() => h.socket.onFrame({ type: 'boot_progress', phase: 'reconciling', total: 14, loaded: 9 }));
    expect(screen.getByTestId('boot-status-chip').textContent).toBe('Setting up apps 9/14');

    // another worker's socket gets no frames: the poll still moves it
    h.apiFetch.mockResolvedValue(ok({ phase: 'reconciling', total: 14, loaded: 12 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(screen.getByTestId('boot-status-chip').textContent).toBe('Setting up apps 12/14');

    act(() => h.socket.onFrame({ type: 'boot_progress', phase: 'done', total: 14, loaded: 14 }));
    expect(screen.queryByTestId('boot-status-chip')).toBeNull();
  });

  it('is invisible when idle, unauthorised or on an older core, and reports failure once via the notification system', async () => {
    h.apiFetch.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });
    const { unmount } = render(<BootStatusChip />);
    await flush();
    expect(screen.queryByTestId('boot-status-chip')).toBeNull();
    expect(h.socket.onFrame).toBeNull(); // no socket before an authorised fetch
    unmount();

    h.apiFetch.mockResolvedValue(ok({ phase: 'failed', total: 3, loaded: 1 }));
    const seen = [];
    const on = (e) => seen.push(e.detail);
    window.addEventListener('aw-notification', on);
    render(<BootStatusChip />);
    await flush();
    act(() => h.socket.onFrame({ type: 'boot_progress', phase: 'failed', total: 3, loaded: 1 }));
    window.removeEventListener('aw-notification', on);
    expect(screen.queryByTestId('boot-status-chip')).toBeNull(); // no sticky chip
    expect(seen).toHaveLength(1); // once, not per frame
    expect(seen[0]).toMatchObject({ level: 'error', message: expect.stringMatching(/failed to set up/) });
  });

  it('keeps polling after a failed poll and ignores a stale poll after a terminal frame', async () => {
    h.apiFetch.mockResolvedValue(ok({ phase: 'reconciling', boot_id: 'b', total: 4, loaded: 1 }));
    render(<BootStatusChip />);
    await flush();
    h.apiFetch.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) });
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(screen.getByTestId('boot-status-chip').textContent).toBe('Setting up apps 1/4');
    h.apiFetch.mockResolvedValue(ok({ phase: 'reconciling', boot_id: 'b', total: 4, loaded: 3 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(screen.getByTestId('boot-status-chip').textContent).toBe('Setting up apps 3/4');

    act(() => h.socket.onFrame({ type: 'boot_progress', phase: 'done', boot_id: 'b', total: 4, loaded: 4 }));
    expect(screen.queryByTestId('boot-status-chip')).toBeNull();
    // a poll captured before the terminal frame arrives late
    let late;
    h.apiFetch.mockImplementation(() => new Promise((r) => { late = r; }));
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(late).toBeUndefined(); // no further polling once done
  });

  it('keeps polling through the startup idle state and picks up reconciling with no socket frames', async () => {
    h.apiFetch.mockResolvedValue(ok({ phase: 'idle' }));
    render(<BootStatusChip />);
    await flush();
    expect(screen.queryByTestId('boot-status-chip')).toBeNull();
    h.apiFetch.mockResolvedValue(ok({ phase: 'reconciling', boot_id: 'b', total: 5, loaded: 2 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(100000); });
    expect(screen.getByTestId('boot-status-chip').textContent).toBe('Setting up apps 2/5');
  });

  it('stops polling an idle core after the grace window', async () => {
    h.apiFetch.mockResolvedValue(ok({ phase: 'idle' }));
    render(<BootStatusChip />);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(605000); });
    const calls = h.apiFetch.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(h.apiFetch.mock.calls.length).toBe(calls);
  });

  it('shows the failure as a visible, closable notification when TopNotifications is mounted (mobile + desktop)', async () => {
    h.apiFetch.mockResolvedValue(ok({ phase: 'failed', total: 3, loaded: 1 }));
    render(<><TopNotifications /><BootStatusChip /></>);
    await flush();
    expect(screen.getByText(/failed to set up/)).toBeTruthy();
    expect(screen.queryByTestId('boot-status-chip')).toBeNull();
  });
});
