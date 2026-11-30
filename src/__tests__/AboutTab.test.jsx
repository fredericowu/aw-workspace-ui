import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

vi.mock('../auth', () => ({ apiFetch: vi.fn() }));
vi.mock('../apiBase', () => ({
  isWorkspaceSpa: () => false, workspaceSlug: () => null, centralApiUrl: (p) => p,
}));

import { apiFetch } from '../auth';
import AboutTab, { renderFact } from '../components/AboutTab';

const json = (body, status = 200) => ({
  ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body,
});

beforeEach(() => {
  apiFetch.mockReset();
  global.fetch = vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => 'text/html' }, json: async () => { throw new Error('html'); } }));
});

describe('AboutTab', () => {
  it('loads with GETs only and renders core version + unlimited/none states', async () => {
    apiFetch.mockResolvedValue(json({
      version: { core: '9.9.9', git_head: 'abcdef1234567890' },
      container: { cpu_limit: { state: 'unlimited' }, memory_limit: { state: 'unlimited' }, memory_used: { state: 'ok', value: 1073741824 } },
      machine: { cpus: { state: 'ok', value: { total: 4, effective: 4 } }, memory: { state: 'unknown', reason: 'meminfo unreadable' } },
      storage: [{ roles: ['workspace'], path: '/w', state: 'ok', total: 2 * 1073741824, used: 1073741824, free: 1073741824 }],
      gpu: { state: 'none_visible' },
    }));
    render(<AboutTab />);
    await waitFor(() => expect(screen.getByText('9.9.9')).toBeTruthy());
    expect(screen.getAllByText(/No limit set/).length).toBe(2);
    expect(screen.getByText(/None exposed/)).toBeTruthy();
    expect(screen.getByText(/Unknown: meminfo unreadable/)).toBeTruthy();
    expect(screen.getByText('Not managed from here.')).toBeTruthy();
    for (const [, opts] of [...apiFetch.mock.calls, ...global.fetch.mock.calls]) {
      expect((opts?.method || 'GET').toUpperCase()).toBe('GET');
    }
  });

  it('falls back to /api/health on /api/about 404 and labels resources', async () => {
    apiFetch.mockImplementation(async (url) =>
      url === '/api/about' ? json({}, 404) : json({ version: '1.0.0' }));
    render(<AboutTab />);
    await waitFor(() => expect(screen.getByText('1.0.0')).toBeTruthy());
    expect(screen.getByText('Needs a newer workspace core')).toBeTruthy();
  });

  it('a failed core source leaves other sections rendered', async () => {
    apiFetch.mockRejectedValue(new Error('boom'));
    render(<AboutTab />);
    await waitFor(() => expect(screen.getAllByText(/Unavailable: boom/).length).toBeGreaterThan(0));
    expect(screen.getByText('Update')).toBeTruthy();
  });

  it('renderFact distinguishes states', () => {
    expect(renderFact({ state: 'unavailable', reason: 'x' })).toBe('Unavailable: x');
    expect(renderFact({ state: 'ok', value: 3 }, (v) => `${v}!`)).toBe('3!');
  });
});

describe('AboutTab engine rows (desktop bridge)', () => {
  const bridge = (engine) => ({
    kind: 'aw-desktop', app_version: '0.1.20', build: {}, workspace: {}, vm: { state: 'ok', cpus: 2, memory_mib: 4096, disk_gib: 80 }, host: {}, engine,
  });
  const withBridge = (body) => {
    apiFetch.mockImplementation(async (url) => (url === '/api/about' ? json({ version: { core: '1.0.0' } }) : json({ version: '1.0.0' })));
    global.fetch = vi.fn(async () => json(body));
  };
  const GiB = 1024 ** 3;

  it('shows the engine, how it was selected, storage and the floor with its source', async () => {
    withBridge(bridge({
      kind: 'bundled', selection_source: 'bundled', version: '6.0.2', api_version: '6.0.2', rootless: true,
      storage: { state: 'ok', total_bytes: 40 * GiB, free_bytes: 4 * GiB, reclaimable_bytes: 20 * GiB },
      floor_bytes: 500 * GiB, floor_source: 'override',
    }));
    render(<AboutTab />);
    await waitFor(() => expect(screen.getByText('bundled, version 6.0.2, API 6.0.2, rootless')).toBeTruthy());
    expect(screen.getByText('4.0 GiB free of 40.0 GiB, up to 20.0 GiB can be freed')).toBeTruthy();
    expect(screen.getByText('500.0 GiB (override)')).toBeTruthy();
    expect(screen.getByText('Engine selection').parentElement.textContent).toContain('bundled');
  });

  it('unknown storage and a missing engine block degrade without guessing', async () => {
    withBridge(bridge({ kind: 'bundled', selection_source: 'bundled', version: null, api_version: null, rootless: null, storage: { state: 'unknown' }, floor_bytes: 10 * GiB, floor_source: 'default' }));
    render(<AboutTab />);
    await waitFor(() => expect(screen.getByText('10.0 GiB (default)')).toBeTruthy());
    expect(screen.getByText('Unknown')).toBeTruthy();
  });

  it('an older desktop without the block shows no engine rows', async () => {
    withBridge(bridge(undefined));
    render(<AboutTab />);
    await waitFor(() => expect(screen.getByText('AW Desktop app')).toBeTruthy());
    expect(screen.queryByText('Engine in use')).toBeNull();
  });
});

describe('AboutTab grow disk row', () => {
  const setup = (diskRes) => {
    apiFetch.mockImplementation(async (url) => (url === '/api/about' ? json({ version: { core: '1.0.0' } }) : json({ version: '1.0.0' })));
    global.fetch = vi.fn(async (url) => (url === '/desktop/v1/engine/disk' ? diskRes : json({
      kind: 'aw-desktop', app_version: '0.1.23', build: {}, workspace: {}, vm: { state: 'ok', cpus: 2, memory_mib: 4096, disk_gib: 40 }, host: {},
      engine: { kind: 'bundled', storage: { state: 'ok', total_bytes: 40 * 1024 ** 3, free_bytes: 2 * 1024 ** 3 }, floor_bytes: 10 * 1024 ** 3 },
    })));
  };
  it('shows a Disk size row with Grow disk next to the engine rows when the bridge offers it', async () => {
    setup(json({ current_gib: 40, options_gib: [80], status: { state: 'idle' } }));
    render(<AboutTab />);
    expect(await screen.findByText('Grow disk…')).toBeTruthy();
    expect(screen.getByText('Disk size')).toBeTruthy();
    expect(screen.getByText('Engine storage')).toBeTruthy();
  });
  it('shows no Disk size row on a desktop without the disk route', async () => {
    setup(json({ error: 'not_found' }, 404));
    render(<AboutTab />);
    await waitFor(() => expect(screen.getByText('Engine storage')).toBeTruthy());
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText('Disk size')).toBeNull();
  });
});
