import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';

vi.mock('../auth', () => ({ apiFetch: vi.fn() }));
vi.mock('../apiBase', () => ({ isWorkspaceSpa: () => false, workspaceSlug: () => null, centralApiUrl: (p) => p }));

import DiskResizeControl, { groupBlockers } from '../components/DiskResizeControl';
import { fetchDiskInfo, requestDiskResize } from '../lib/aboutApi';

const res = (body, { status = 200, type = 'application/json' } = {}) => ({
  ok: status < 400, status, headers: { get: () => type }, json: async () => body,
});
const info = (over = {}) => ({ current_gib: 40, host_free_bytes: 500 * 1024 ** 3, options_gib: [80, 120], max_gib: 2048, status: { state: 'idle' }, ...over });


// Type a size, press the primary button, land on the confirm step.
const openConfirm = async (n, verb = 'Grow') => {
  fireEvent.change(await screen.findByLabelText('Disk size in GiB'), { target: { value: String(n) } });
  fireEvent.click(screen.getByText(`${verb} to ${n} GiB`));
};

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
  it('requestDiskResize POSTs size and confirm:true as JSON', async () => {
    global.fetch.mockResolvedValue(res({ ok: true }, { status: 202 }));
    expect(await requestDiskResize(120)).toEqual({ status: 202, body: { ok: true } });
    const [url, opts] = global.fetch.mock.calls[0];
    expect(url).toBe('/desktop/v1/engine/disk');
    expect(opts.method).toBe('POST');
    expect(JSON.parse(opts.body)).toEqual({ disk_gib: 120, confirm: true });
  });
  it('requestDiskResize reports status 0 when the desktop does not answer', async () => {
    global.fetch.mockRejectedValue(new TypeError('x'));
    expect(await requestDiskResize(80)).toEqual({ status: 0, body: {} });
  });
});

describe('DiskResizeControl', () => {
  const posts = () => global.fetch.mock.calls.filter(([, o]) => o?.method === 'POST');

  it('says so, with no button, without a desktop disk route', async () => {
    global.fetch.mockResolvedValue(res('<html>', { type: 'text/html' }));
    render(<DiskResizeControl />);
    expect((await screen.findByTestId('disk-no-route')).textContent).toMatch(/not available in this version/);
    expect(screen.queryByLabelText('Disk size in GiB')).toBeNull();
  });

  it('loading is GET only; the usage bar shows used, free and total; nothing is sent until the confirm button', async () => {
    global.fetch.mockResolvedValue(res(info({ used_bytes: 38.3 * 1024 ** 3 })));
    render(<DiskResizeControl />);
    const bar = await screen.findByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('96');
    expect(screen.getByTestId('disk-usage').textContent).toMatch(/38\.3 GiB used of 40 GiB/);
    expect(screen.getByTestId('disk-usage').textContent).toMatch(/Free 1\.7 GiB/);
    expect(screen.getByRole('note').textContent).toMatch(/nearly full/);
    expect([...screen.getByTestId('disk-suggestions').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['80 GiB', '120 GiB']);
    fireEvent.change(screen.getByLabelText('Disk size in GiB'), { target: { value: '80' } });
    expect(posts()).toHaveLength(0);
    fireEvent.click(screen.getByText('Grow to 80 GiB'));
    expect(screen.getByText(/workspace restarts/)).toBeTruthy();
    expect(posts()).toHaveLength(0);
    fireEvent.click(screen.getByText('Cancel'));
    expect(posts()).toHaveLength(0);
  });

  it('GROW is always the first thing on the page even when shrink is blocked', async () => {
    global.fetch.mockResolvedValue(res(info({ shrink_supported: false, shrink_unsupported_reason: 'Shrinking is not available right now.', shrink_blockers: ['The volume "e9db2ed49d34cbf62dc58b02262975dca2bbe90a5073c0bad8c99fdfa2f78a26" would be lost by a shrink.'] })));
    render(<DiskResizeControl />);
    expect(await screen.findByLabelText('Disk size in GiB')).toBeTruthy();
    const root = screen.getByTestId('disk-resize');
    const html = root.innerHTML;
    expect(html.indexOf('disk-size-form')).toBeLessThan(html.indexOf('shrink-blockers'));
    expect(screen.getByTestId('shrink-blockers').hasAttribute('open')).toBe(false); // collapsed
    expect(screen.getByTestId('shrink-blockers').textContent).toMatch(/1 data volume/);
    expect(screen.getByTestId('shrink-blockers').textContent).not.toMatch(/e9db2ed49d34cbf62dc58b02262975dca2bbe90a5073c0bad8c99fdfa2f78a26/);
    fireEvent.change(screen.getByLabelText('Disk size in GiB'), { target: { value: '80' } });
    expect(screen.getByText('Grow to 80 GiB').disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('Disk size in GiB'), { target: { value: '30' } });
    expect(screen.getByTestId('shrink-reason').textContent).toMatch(/Shrinking is not available right now/);
    expect(screen.getByText('Enter a new size').disabled).toBe(true);
  });

  it('groupBlockers folds per-volume sentences into a list', () => {
    const g = groupBlockers(['A previous disk is kept.', 'The volume "abc" would be lost by a shrink.', 'The volume "def" would be lost by a shrink.']);
    expect(g.volumes).toEqual(['abc', 'def']);
    expect(g.other).toEqual(['A previous disk is kept.']);
  });

  it('confirming POSTs the chosen size with confirm:true and shows progress', async () => {
    global.fetch.mockImplementation(async (_u, o) => (o?.method === 'POST' ? res({ ok: true }, { status: 202 }) : res(info())));
    render(<DiskResizeControl />);
    await openConfirm(120);
    fireEvent.click(screen.getByText('Grow to 120 GiB and restart workspace'));
    expect(await screen.findByTestId('disk-progress')).toBeTruthy();
    expect(screen.getByTestId('disk-progress').textContent).toContain('120 GiB');
    expect(posts()).toHaveLength(1);
    expect(JSON.parse(posts()[0][1].body)).toEqual({ disk_gib: 120, confirm: true });
  });

  it('a refusal (400/409) shows the reason in the dialog and does not claim progress', async () => {
    global.fetch.mockImplementation(async (_u, o) => (o?.method === 'POST' ? res({ ok: false, message: 'Another operation is in progress.' }, { status: 409 }) : res(info())));
    render(<DiskResizeControl />);
    await openConfirm(80);
    fireEvent.click(screen.getByText('Grow to 80 GiB and restart workspace'));
    expect((await screen.findByRole('alert')).textContent).toBe('Another operation is in progress.');
    expect(screen.queryByTestId('disk-progress')).toBeNull();
  });

  it('a lost POST response is reconciled with the status endpoint: grow running', async () => {
    let posted = false;
    global.fetch.mockImplementation(async (_u, o) => {
      if (o?.method === 'POST') { posted = true; throw new TypeError('x'); }
      return res(posted ? info({ status: { state: 'running', phase: 'stopping', target_gib: 80 } }) : info());
    });
    render(<DiskResizeControl />);
    await openConfirm(80);
    fireEvent.click(screen.getByText('Grow to 80 GiB and restart workspace'));
    expect(await screen.findByTestId('disk-progress')).toBeTruthy();
  });

  it('a lost POST response with an idle status at the same size stays unknown (Desktop may still be preflighting)', async () => {
    global.fetch.mockImplementation(async (_u, o) => { if (o?.method === 'POST') throw new TypeError('x'); return res(info()); });
    render(<DiskResizeControl />);
    await openConfirm(80);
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
    render(<DiskResizeControl />);
    await openConfirm(80);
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
    render(<DiskResizeControl />);
    await openConfirm(120);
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
    expect((await screen.findByRole('alert')).textContent).toMatch(/Could not resize the disk: Disk full\./);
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
    render(<DiskResizeControl />);
    expect((await screen.findByTestId('disk-unsupported')).textContent).toBe('Not enforced on Windows.');
    expect(screen.queryByLabelText('Disk size in GiB')).toBeNull();
  });

  it('a lost POST response and an unreachable status is unknown: no claim, no second confirm', async () => {
    let posted = false;
    global.fetch.mockImplementation(async (_u, o) => {
      if (o?.method === 'POST') { posted = true; throw new TypeError('x'); }
      if (posted) throw new TypeError('down');
      return res(info());
    });
    render(<DiskResizeControl />);
    await openConfirm(80);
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
    render(<DiskResizeControl />);
    expect(await screen.findByTestId('disk-progress')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(screen.getByTestId('disk-progress')).toBeTruthy();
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
    render(<DiskResizeControl />);
    expect((await screen.findByTestId('disk-progress')).textContent).toMatch(/Stopping the workspace/);
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(screen.getByTestId('disk-progress')).toBeTruthy(); // the failed poll keeps the last state
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect((await screen.findByRole('status')).textContent).toMatch(/The disk is now 80 GiB/);
    expect(screen.queryByTestId('disk-progress')).toBeNull();
  });

  it('a stray non-JSON poll reply mid-resize keeps the progress view instead of "update the app"', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const seq = [
      res(info({ status: { state: 'running', phase: 'stopping', target_gib: 80 } })),
      res('<html>', { type: 'text/html' }),
    ];
    global.fetch.mockImplementation(async () => seq.shift() ?? res(info({ status: { state: 'running', phase: 'stopping', target_gib: 80 } })));
    render(<DiskResizeControl />);
    await screen.findByTestId('disk-progress');
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(screen.queryByTestId('disk-no-route')).toBeNull();
    expect(screen.getByTestId('disk-progress')).toBeTruthy();
  });

  it('shows a failed grow with its message', async () => {
    global.fetch.mockResolvedValue(res(info({ status: { state: 'failed', message: 'The disk could not be resized.' } })));
    render(<DiskResizeControl />);
    expect((await screen.findByRole('alert')).textContent).toBe('Could not resize the disk: The disk could not be resized.');
  });

  it('no offered size: no grow button, says why', async () => {
    global.fetch.mockResolvedValue(res(info({ options_gib: [], host_free_bytes: 5 * 1024 ** 3 })));
    render(<DiskResizeControl />);
    expect(await screen.findByText(/No larger size fits/)).toBeTruthy();
    expect(screen.getByText('Enter a new size').disabled).toBe(true);
  });
});

describe('DiskResizeControl: free space', () => {
  it('does not claim nothing fits when the bridge lists no quick sizes but the typed bound allows growth', async () => {
    global.fetch = vi.fn().mockResolvedValue(res(info({ options_gib: [], host_free_bytes: 45 * 1024 ** 3 })));
    render(<DiskResizeControl />);
    await screen.findByLabelText('Disk size in GiB');
    expect(screen.queryByText(/No larger size fits/)).toBeNull();
    expect(screen.getByText(/Up to 75 GiB fits/)).toBeTruthy();
  });
});

describe('DiskResizeControl shrink and previous disk', () => {
  const posts = () => global.fetch.mock.calls.filter(([, o]) => o?.method === 'POST');
  const shrinkInfo = (over = {}) => info({ current_gib: 80, options_gib: [120], used_bytes: 20 * 1024 ** 3, min_gib: 30, shrink_supported: true, shrink_blockers: [], previous_disk: null, ...over });

  it('without shrink_supported a smaller size is refused with the reason and there is no previous-disk panel', async () => {
    global.fetch.mockResolvedValue(res(info()));
    render(<DiskResizeControl />);
    fireEvent.change(await screen.findByLabelText('Disk size in GiB'), { target: { value: '20' } });
    expect(screen.getByText('Enter a new size').disabled).toBe(true);
    expect(screen.queryByTestId('previous-disk')).toBeNull();
  });

  it('a shrink needs the tick box, shows the warnings, and POSTs confirm_shrink', async () => {
    global.fetch.mockImplementation(async (_u, o) => (o?.method === 'POST' ? res({ ok: true }, { status: 202 }) : res(shrinkInfo())));
    render(<DiskResizeControl />);
    await openConfirm(50, 'Shrink');
    const btn = screen.getByText('Shrink to 50 GiB and restart workspace');
    expect(btn.disabled).toBe(true);
    const warn = screen.getByTestId('shrink-warning').textContent;
    expect(warn).toMatch(/5 to 15 minutes/);
    expect(warn).toMatch(/images are downloaded again/);
    expect(warn).toMatch(/by hand inside an app container are not carried over/);
    expect(warn).toMatch(/old disk is kept until you delete it/);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    expect(await screen.findByTestId('disk-progress')).toBeTruthy();
    expect(JSON.parse(posts()[0][1].body)).toEqual({ disk_gib: 50, confirm: true, confirm_shrink: true });
  });

  it('a size under min_gib or equal to the current one cannot be confirmed', async () => {
    global.fetch.mockResolvedValue(res(shrinkInfo()));
    render(<DiskResizeControl />);
    fireEvent.change(await screen.findByLabelText('Disk size in GiB'), { target: { value: '20' } });
    expect(screen.getByText('Enter a new size').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Disk size in GiB'), { target: { value: '80' } });
    expect(screen.getByText('Enter a new size').disabled).toBe(true);
  });

  it('a lost POST after a shrink completed is recognised by the smaller size', async () => {
    let posted = false;
    global.fetch.mockImplementation(async (_u, o) => {
      if (o?.method === 'POST') { posted = true; throw new TypeError('x'); }
      return res(posted ? shrinkInfo({ current_gib: 50 }) : shrinkInfo());
    });
    render(<DiskResizeControl />);
    await openConfirm(50, 'Shrink');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByText('Shrink to 50 GiB and restart workspace'));
    expect((await screen.findByRole('status')).textContent).toMatch(/The disk is now 50 GiB/);
  });

  it('shows why a shrink is not offered, collapsed, with the blockers', async () => {
    global.fetch.mockResolvedValue(res(shrinkInfo({ shrink_supported: false, shrink_unsupported_reason: 'Shrinking is not available right now.', shrink_blockers: ['The volume "data" would be lost by a shrink.', 'A previous disk is kept. Delete it or restore it first.'] })));
    render(<DiskResizeControl />);
    await screen.findByLabelText('Disk size in GiB');
    const d = screen.getByTestId('shrink-blockers');
    expect(d.textContent).toMatch(/2 reasons/);
    expect(d.textContent).toMatch(/previous disk is kept/);
    expect(d.textContent).toMatch(/1 data volume/);
  });

  it('lists the previous disk; Delete and Restore each need their own confirm and POST the action', async () => {
    global.fetch.mockImplementation(async (_u, o) => (o?.method === 'POST' ? res({ ok: true }, { status: 202 }) : res(shrinkInfo({ previous_disk: { size_gib: 80, bytes_on_host: 20 * 1024 ** 3 } }))));
    render(<DiskResizeControl />);
    expect((await screen.findByTestId('previous-disk')).textContent).toMatch(/80 GiB/);
    fireEvent.click(screen.getByText('Delete'));
    expect(posts()).toHaveLength(0);
    fireEvent.click(screen.getByText('Cancel'));
    fireEvent.click(screen.getByText('Restore'));
    fireEvent.click(screen.getByText('Restore previous disk and restart workspace'));
    expect(await screen.findByTestId('disk-progress')).toBeTruthy();
    expect(posts()).toHaveLength(1);
    expect(posts()[0][0]).toBe('/desktop/v1/engine/disk/previous');
    expect(JSON.parse(posts()[0][1].body)).toEqual({ action: 'restore', confirm: true });
  });

  it('a refused previous-disk action shows the reason', async () => {
    global.fetch.mockImplementation(async (_u, o) => (o?.method === 'POST' ? res({ ok: false, message: 'Busy.' }, { status: 409 }) : res(shrinkInfo({ previous_disk: { size_gib: 80 } }))));
    render(<DiskResizeControl />);
    fireEvent.click(await screen.findByText('Delete'));
    fireEvent.click(screen.getByText('Delete previous disk'));
    expect((await screen.findByRole('alert')).textContent).toBe('Busy.');
  });

  it('editing the size clears the shrink tick; a cleared field never reads NaN', async () => {
    global.fetch.mockResolvedValue(res(info({ current_gib: 80, options_gib: [120, 160], min_gib: 30, shrink_supported: true })));
    render(<DiskResizeControl />);
    await openConfirm(50, 'Shrink');
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('checkbox').checked).toBe(true);
    fireEvent.change(screen.getByLabelText('Disk size in GiB'), { target: { value: '40' } });
    fireEvent.click(screen.getByText('Shrink to 40 GiB'));
    expect(screen.getByRole('checkbox').checked).toBe(false);
    fireEvent.change(screen.getByLabelText('Disk size in GiB'), { target: { value: '' } });
    expect(screen.queryByText(/NaN/)).toBeNull();
    expect(screen.getByText('Enter a new size').disabled).toBe(true);
  });
});
