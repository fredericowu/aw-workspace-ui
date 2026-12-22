import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

vi.mock('../auth', () => ({ apiFetch: vi.fn() }));
vi.mock('../apiBase', () => ({ isWorkspaceSpa: () => false, workspaceSlug: () => null, centralApiUrl: (p) => p }));

import DesktopPermissionsTab from '../components/DesktopPermissionsTab';
import { fetchDesktopPermissions, requestDesktopPermission } from '../lib/aboutApi';

const res = (body, { status = 200, type = 'application/json' } = {}) => ({ ok: status < 400, status, headers: { get: () => type }, json: async () => body });
const row = (key, status) => ({ key, label: key === 'screen' ? 'Screen & System Audio Recording' : 'Accessibility', purpose: 'Why.', component: 'AWInput', status });
const snap = (a, s, extra = {}) => ({ supported: true, rows: [row('accessibility', a), row('screen', s)], ...extra });

beforeEach(() => { global.fetch = vi.fn(); });

describe('permissions api', () => {
  it('fetch: body, null for no route or html, undefined when it fails', async () => {
    global.fetch.mockResolvedValueOnce(res(snap('granted', 'missing')));
    expect((await fetchDesktopPermissions()).rows).toHaveLength(2);
    expect(global.fetch.mock.calls[0][0]).toBe('/desktop/v1/permissions');
    global.fetch.mockResolvedValueOnce(res('<html>', { type: 'text/html' }));
    expect(await fetchDesktopPermissions()).toBeNull();
    global.fetch.mockResolvedValueOnce(res({ error: 'not_found' }, { status: 404 }));
    expect(await fetchDesktopPermissions()).toBeNull();
    global.fetch.mockRejectedValueOnce(new TypeError('x'));
    expect(await fetchDesktopPermissions()).toBeUndefined();
  });
  it('request POSTs the permission with confirm:true as JSON', async () => {
    global.fetch.mockResolvedValue(res({ result: 'prompted' }));
    expect(await requestDesktopPermission('screen')).toEqual({ status: 200, body: { result: 'prompted' } });
    const [url, opts] = global.fetch.mock.calls[0];
    expect(url).toBe('/desktop/v1/permissions/request');
    expect(opts.method).toBe('POST');
    expect(JSON.parse(opts.body)).toEqual({ permission: 'screen', confirm: true });
  });
});

describe('DesktopPermissionsTab', () => {
  it('shows Granted, Missing and Unknown per row', async () => {
    global.fetch.mockResolvedValueOnce(res(snap('granted', 'unknown')));
    render(<DesktopPermissionsTab />);
    await waitFor(() => expect(screen.getByTestId('perm-status-accessibility').textContent).toBe('Granted'));
    expect(screen.getByTestId('perm-status-screen').textContent).toBe('Unknown');
  });

  it('Check now re-reads silently and reflects a grant then a revocation, with no request call', async () => {
    global.fetch.mockResolvedValueOnce(res(snap('missing', 'missing')));
    render(<DesktopPermissionsTab />);
    await waitFor(() => expect(screen.getByTestId('perm-status-screen').textContent).toBe('Missing'));
    global.fetch.mockResolvedValueOnce(res(snap('granted', 'granted')));
    fireEvent.click(screen.getByText('Check now'));
    await waitFor(() => expect(screen.getByTestId('perm-status-screen').textContent).toBe('Granted'));
    global.fetch.mockResolvedValueOnce(res(snap('granted', 'missing')));
    fireEvent.click(screen.getByText('Check now'));
    await waitFor(() => expect(screen.getByTestId('perm-status-screen').textContent).toBe('Missing'));
    expect(global.fetch.mock.calls.every(([u, o]) => u === '/desktop/v1/permissions' && !o?.method)).toBe(true);
  });

  it('Request again asks for that row only and never flips the status to Granted', async () => {
    global.fetch.mockResolvedValueOnce(res(snap('missing', 'missing')));
    render(<DesktopPermissionsTab />);
    await waitFor(() => screen.getByTestId('perm-row-screen'));
    global.fetch.mockResolvedValueOnce(res({ result: 'opened_settings' }));
    fireEvent.click(screen.getByTestId('perm-row-screen').querySelector('button'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/System Settings is open/));
    expect(JSON.parse(global.fetch.mock.calls[1][1].body)).toEqual({ permission: 'screen', confirm: true });
    expect(screen.getByTestId('perm-status-screen').textContent).toBe('Missing');
  });

  it('reports an unreachable helper on request and an unavailable helper as Unknown', async () => {
    global.fetch.mockResolvedValueOnce(res(snap('unknown', 'unknown', { reason: 'helper_unavailable' })));
    render(<DesktopPermissionsTab />);
    await waitFor(() => screen.getByText(/did not answer/));
    global.fetch.mockResolvedValueOnce(res({ error: 'helper_unavailable' }, { status: 503 }));
    fireEvent.click(screen.getByTestId('perm-row-accessibility').querySelector('button'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/couldn't reach/));
  });

  it('handles an older desktop, a failing check and a build without the helper', async () => {
    global.fetch.mockResolvedValueOnce(res({ error: 'not_found' }, { status: 404 }));
    const a = render(<DesktopPermissionsTab />);
    await waitFor(() => screen.getByText(/does not report permissions/));
    a.unmount();
    global.fetch.mockRejectedValueOnce(new TypeError('x'));
    const b = render(<DesktopPermissionsTab />);
    await waitFor(() => screen.getByRole('alert'));
    b.unmount();
    global.fetch.mockResolvedValueOnce(res({ supported: false, rows: [], reason: 'helper_unavailable' }));
    render(<DesktopPermissionsTab />);
    await waitFor(() => screen.getByText(/does not include the input helper/));
  });

  it('a failed re-check shows the rows as Unknown, not the stale answer', async () => {
    global.fetch.mockResolvedValueOnce(res(snap('granted', 'granted')));
    render(<DesktopPermissionsTab />);
    await waitFor(() => expect(screen.getByTestId('perm-status-screen').textContent).toBe('Granted'));
    global.fetch.mockRejectedValueOnce(new TypeError('bridge down'));
    fireEvent.click(screen.getByText('Check now'));
    await waitFor(() => screen.getByRole('alert'));
    expect(screen.getByTestId('perm-status-accessibility').textContent).toBe('Unknown');
    expect(screen.getByTestId('perm-status-screen').textContent).toBe('Unknown');
  });
});
