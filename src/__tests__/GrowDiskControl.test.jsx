import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';

vi.mock('../auth', () => ({ apiFetch: vi.fn() }));
vi.mock('../apiBase', () => ({ isWorkspaceSpa: () => false, workspaceSlug: () => null, centralApiUrl: (p) => p }));

import GrowDiskControl from '../components/GrowDiskControl';
import { fetchDiskInfo, requestDiskGrow } from '../lib/aboutApi';

const res = (body, { status = 200, type = 'application/json' } = {}) => ({
  ok: status < 400, status, headers: { get: () => type }, json: async () => body,
});
const info = (over = {}) => ({ current_gib: 40, host_free_bytes: 500 * 1024 ** 3, options_gib: [80, 120], max_gib: 2048, status: { state: 'idle' }, ...over });


beforeEach(() => { global.fetch = vi.fn(); });
afterEach(() => { vi.useRealTimers(); });

describe('disk api', () => {
  it('fetchDiskInfo: body for the bridge, null for no route, undefined when the request fails', async () => {
    global.fetch.mockResolvedValueOnce(res(info()));
    expect((await fetchDiskInfo()).options_gib).toEqual([80, 120]);
    expect(global.fetch.mock.calls[0][0]).toBe('/desktop/v1/engine/disk');
    global.fetch.mockResolvedValueOnce(res('<html>', { type: 'text/html' }));
    expect(await fetchDiskInfo()).toBeNull();
    global.fetch.mockResolvedValueOnce(res({ error: 'not_found' }, { status: 404 }));
    expect(await fetchDiskInfo()).toBeNull();
    global.fetch.mockRejectedValueOnce(new TypeError('x'));
    expect(await fetchDiskInfo()).toBeUndefined();
  });
  it('requestDiskGrow POSTs size and confirm:true as JSON', async () => {
    global.fetch.mockResolvedValue(res({ ok: true }, { status: 202 }));
    expect(await requestDiskGrow(120)).toEqual({ status: 202, body: { ok: true } });
    const [url, opts] = global.fetch.mock.calls[0];
    expect(url).toBe('/desktop/v1/engine/disk');
    expect(opts.method).toBe('POST');
    expect(JSON.parse(opts.body)).toEqual({ disk_gib: 120, confirm: true });
  });
  it('requestDiskGrow reports status 0 when the desktop does not answer', async () => {
    global.fetch.mockRejectedValue(new TypeError('x'));
    expect(await requestDiskGrow(80)).toEqual({ status: 0, body: {} });
  });
});

describe('GrowDiskControl', () => {
  const posts = () => global.fetch.mock.calls.filter(([, o]) => o?.method === 'POST');

  it('renders nothing without a desktop disk route', async () => {
    global.fetch.mockResolvedValue(res('<html>', { type: 'text/html' }));
    const { container } = render(<GrowDiskControl />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });

  it('loading is GET only; the picker lists only the offered sizes and nothing is sent until the confirm button', async () => {
    global.fetch.mockResolvedValue(res(info()));
    render(<GrowDiskControl />);
    fireEvent.click(await screen.findByText('Grow disk…'));
    const sel = screen.getByLabelText('New disk size');
    expect([...sel.options].map((o) => o.value)).toEqual(['80', '120']);
    expect(screen.getByText(/workspace restarts/)).toBeTruthy();
    expect(screen.getByText(/cannot be made smaller/)).toBeTruthy();
    expect(posts()).toHaveLength(0);
    fireEvent.click(screen.getByText('Cancel'));
    expect(posts()).toHaveLength(0);
  });

  it('confirming POSTs the chosen size with confirm:true and shows progress', async () => {
    global.fetch.mockImplementation(async (_u, o) => (o?.method === 'POST' ? res({ ok: true }, { status: 202 }) : res(info())));
    render(<GrowDiskControl />);
    fireEvent.click(await screen.findByText('Grow disk…'));
    fireEvent.change(screen.getByLabelText('New disk size'), { target: { value: '120' } });
    fireEvent.click(screen.getByText('Grow to 120 GiB and restart workspace'));
    expect(await screen.findByTestId('grow-disk-progress')).toBeTruthy();
    expect(screen.getByTestId('grow-disk-progress').textContent).toContain('120 GiB');
    expect(posts()).toHaveLength(1);
    expect(JSON.parse(posts()[0][1].body)).toEqual({ disk_gib: 120, confirm: true });
  });

  it('a refusal (400/409) shows the reason in the dialog and does not claim progress', async () => {
    global.fetch.mockImplementation(async (_u, o) => (o?.method === 'POST' ? res({ ok: false, message: 'Another operation is in progress.' }, { status: 409 }) : res(info())));
    render(<GrowDiskControl />);
    fireEvent.click(await screen.findByText('Grow disk…'));
    fireEvent.click(screen.getByText('Grow to 80 GiB and restart workspace'));
    expect((await screen.findByRole('alert')).textContent).toBe('Another operation is in progress.');
    expect(screen.queryByTestId('grow-disk-progress')).toBeNull();
  });

  it('a lost POST response is reconciled with the status endpoint: grow running', async () => {
    let posted = false;
    global.fetch.mockImplementation(async (_u, o) => {
      if (o?.method === 'POST') { posted = true; throw new TypeError('x'); }
      return res(posted ? info({ status: { state: 'running', phase: 'stopping', target_gib: 80 } }) : info());
    });
    render(<GrowDiskControl />);
    fireEvent.click(await screen.findByText('Grow disk…'));
    fireEvent.click(screen.getByText('Grow to 80 GiB and restart workspace'));
    expect(await screen.findByTestId('grow-disk-progress')).toBeTruthy();
  });

  it('a lost POST response with an idle status at the same size stays unknown (Desktop may still be preflighting)', async () => {
    global.fetch.mockImplementation(async (_u, o) => { if (o?.method === 'POST') throw new TypeError('x'); return res(info()); });
    render(<GrowDiskControl />);
    fireEvent.click(await screen.findByText('Grow disk…'));
    fireEvent.click(screen.getByText('Grow to 80 GiB and restart workspace'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/unknown whether the grow started/);
    expect(alert.textContent).not.toMatch(/Nothing was changed/);
    expect(screen.getByText('Grow to 80 GiB and restart workspace').disabled).toBe(true);
  });

  const lostPost = (after) => {
    let posted = false;
    global.fetch.mockImplementation(async (_u, o) => {
      if (o?.method === 'POST') { posted = true; throw new TypeError('x'); }
      return res(posted ? after : info());
    });
  };
  const confirmGrow = async () => {
    render(<GrowDiskControl />);
    fireEvent.click(await screen.findByText('Grow disk…'));
    fireEvent.click(screen.getByText('Grow to 80 GiB and restart workspace'));
  };

  it('a lost POST response after the grow completed shows the new size, not "Nothing was changed"', async () => {
    lostPost(info({ current_gib: 80, options_gib: [120], status: { state: 'idle' } }));
    await confirmGrow();
    expect((await screen.findByRole('status')).textContent).toMatch(/The disk is now 80 GiB/);
    expect(screen.queryByText(/Nothing was changed/)).toBeNull();
  });

  it('a terminal result left over from an earlier grow is not taken as this attempt', async () => {
    const old = { state: 'done', target_gib: 80, message: 'The disk is now 80 GiB.' };
    let posted = false;
    global.fetch.mockImplementation(async (_u, o) => {
      if (o?.method === 'POST') { posted = true; throw new TypeError('x'); }
      return res(info({ current_gib: 80, options_gib: [120], status: old }));
    });
    render(<GrowDiskControl />);
    fireEvent.click(await screen.findByText('Grow disk…'));
    fireEvent.change(screen.getByLabelText('New disk size'), { target: { value: '120' } });
    fireEvent.click(screen.getByText('Grow to 120 GiB and restart workspace'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/unknown whether the grow started/);
    expect(posted).toBe(true);
  });

  it('an unreadable disk size after a lost POST is unknown and keeps the alert visible', async () => {
    let posted = false;
    global.fetch.mockImplementation(async (_u, o) => {
      if (o?.method === 'POST') { posted = true; throw new TypeError('x'); }
      return res(posted ? info({ current_gib: null, options_gib: [] }) : info());
    });
    await confirmGrow();
    expect((await screen.findByRole('alert')).textContent).toMatch(/unknown whether the grow started/);
  });

  it('a lost POST response with a done status shows done', async () => {
    lostPost(info({ current_gib: 80, status: { state: 'done', target_gib: 80, message: 'The disk is now 80 GiB.' } }));
    await confirmGrow();
    expect((await screen.findByRole('status')).textContent).toMatch(/The disk is now 80 GiB/);
    expect(screen.queryByText(/Nothing was changed/)).toBeNull();
  });

  it('a lost POST response with a failed status shows the failure', async () => {
    lostPost(info({ status: { state: 'failed', target_gib: 80, message: 'Disk full.' } }));
    await confirmGrow();
    expect((await screen.findByRole('alert')).textContent).toMatch(/Could not grow the disk: Disk full\./);
  });

  it('an HTTP 500 to the POST is reconciled the same way', async () => {
    let posted = false;
    global.fetch.mockImplementation(async (_u, o) => {
      if (o?.method === 'POST') { posted = true; return res({}, { status: 500 }); }
      return res(posted ? info({ current_gib: 80, options_gib: [120] }) : info());
    });
    await confirmGrow();
    expect((await screen.findByRole('status')).textContent).toMatch(/The disk is now 80 GiB/);
  });

  it('grow_supported:false shows the honest note and no Grow button', async () => {
    global.fetch.mockResolvedValue(res(info({ options_gib: [], grow_supported: false, grow_unsupported_reason: 'Not enforced on Windows.' })));
    render(<GrowDiskControl />);
    expect((await screen.findByTestId('grow-disk-unsupported')).textContent).toBe('Not enforced on Windows.');
    expect(screen.queryByText('Grow disk…')).toBeNull();
  });

  it('a lost POST response and an unreachable status is unknown: no claim, no second confirm', async () => {
    let posted = false;
    global.fetch.mockImplementation(async (_u, o) => {
      if (o?.method === 'POST') { posted = true; throw new TypeError('x'); }
      if (posted) throw new TypeError('down');
      return res(info());
    });
    render(<GrowDiskControl />);
    fireEvent.click(await screen.findByText('Grow disk…'));
    fireEvent.click(screen.getByText('Grow to 80 GiB and restart workspace'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/unknown whether the grow started/);
    expect(alert.textContent).not.toMatch(/Nothing was changed/);
    expect(screen.getByText('Grow to 80 GiB and restart workspace').disabled).toBe(true);
  });

  it('keeps polling through an HTTP 500 and then shows done', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const seq = [
      res(info({ status: { state: 'running', phase: 'stopping', target_gib: 80 } })),
      res({ error: 'boom' }, { status: 500 }),
      res(info({ status: { state: 'done', target_gib: 80, message: 'The disk is now 80 GiB.' }, options_gib: [120] })),
    ];
    global.fetch.mockImplementation(async () => seq.shift() ?? res(info()));
    render(<GrowDiskControl />);
    expect(await screen.findByTestId('grow-disk-progress')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(screen.getByTestId('grow-disk-progress')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect((await screen.findByRole('status')).textContent).toMatch(/The disk is now 80 GiB/);
  });

  it('polls while running, survives a failed poll, and shows done', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const seq = [
      res(info({ status: { state: 'running', phase: 'stopping', target_gib: 80 } })),
      new TypeError('workspace restarting'),
      res(info({ status: { state: 'done', target_gib: 80, message: 'The disk is now 80 GiB.' }, options_gib: [120] })),
    ];
    global.fetch.mockImplementation(async () => { const n = seq.shift() ?? res(info()); if (n instanceof Error) throw n; return n; });
    render(<GrowDiskControl />);
    expect((await screen.findByTestId('grow-disk-progress')).textContent).toMatch(/Stopping the workspace/);
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(screen.getByTestId('grow-disk-progress')).toBeTruthy(); // the failed poll keeps the last state
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect((await screen.findByRole('status')).textContent).toMatch(/The disk is now 80 GiB/);
    expect(screen.queryByTestId('grow-disk-progress')).toBeNull();
  });

  it('shows a failed grow with its message', async () => {
    global.fetch.mockResolvedValue(res(info({ status: { state: 'failed', message: 'The disk could not be resized.' } })));
    render(<GrowDiskControl />);
    expect((await screen.findByRole('alert')).textContent).toBe('Could not grow the disk: The disk could not be resized.');
  });

  it('no offered size: no button, says why', async () => {
    global.fetch.mockResolvedValue(res(info({ options_gib: [] })));
    render(<GrowDiskControl />);
    expect(await screen.findByText(/No larger size fits/)).toBeTruthy();
    expect(screen.queryByText('Grow disk…')).toBeNull();
  });
});
