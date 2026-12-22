// "Shutdown" is the last AW Menu row and exists only inside AW Desktop (detected via the loopback bridge probe).
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { it, expect, vi, describe, beforeEach, afterEach } from 'vitest';

vi.mock('../auth', () => ({
  apiFetch: vi.fn(() => Promise.resolve({ json: () => Promise.resolve({ repos: [] }) })),
  wsUrl: vi.fn((path) => `ws://localhost${path}`),
  isAuthWsClose: vi.fn(() => false),
  notifyWsAuthFailed: vi.fn(),
}));
import LogoMenu from '../components/LogoMenu';

const props = () => ({
  onOpenSettings: vi.fn(), onLogout: vi.fn(), components: [], openWindows: new Set(),
  onToggleWindow: vi.fn(), onAction: vi.fn(), onOpenApp: vi.fn(), workspaceApps: [],
});
const json = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body });
const html = () => ({ ok: true, status: 200, headers: { get: () => 'text/html' }, json: async () => { throw new Error('html'); } });

let calls;
function stubFetch({ desktop, shutdownStatus = 202 }) {
  calls = [];
  globalThis.fetch = vi.fn(async (url, init) => {
    calls.push([url, init?.method || 'GET', init?.body]);
    if (url === '/desktop/v1/about') return desktop ? json({ kind: 'aw-desktop' }) : html();
    if (url === '/desktop/v1/shutdown') return json({ ok: shutdownStatus === 202 }, shutdownStatus);
    return json({});
  });
}
const openMenu = () => fireEvent.click(screen.getByLabelText('Workspace menu'));

describe('LogoMenu Shutdown', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it('is absent outside AW Desktop', async () => {
    stubFetch({ desktop: false });
    render(<LogoMenu {...props()} />);
    openMenu();
    await waitFor(() => expect(calls.some((c) => c[0] === '/desktop/v1/about')).toBe(true));
    expect(screen.queryByLabelText('Shutdown')).toBeNull();
  });

  it('is the last row in AW Desktop, and needs a confirm before calling the bridge', async () => {
    stubFetch({ desktop: true });
    render(<LogoMenu {...props()} />);
    openMenu();
    const btn = await screen.findByLabelText('Shutdown');
    const all = Array.from(document.querySelectorAll('button'));
    expect(all[all.length - 1]).toBe(btn);
    fireEvent.click(btn);
    expect(calls.some((c) => c[0] === '/desktop/v1/shutdown')).toBe(false);
    fireEvent.click(screen.getByText('Cancel'));
    expect(screen.getByLabelText('Shutdown')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Shutdown'));
    fireEvent.click(screen.getByText('Shut down'));
    await waitFor(() => expect(calls.some((c) => c[0] === '/desktop/v1/shutdown' && c[1] === 'POST' && c[2] === '{"confirm":true}')).toBe(true));
  });

  it('a refused shutdown (older desktop) says so and offers a retry', async () => {
    stubFetch({ desktop: true, shutdownStatus: 404 });
    render(<LogoMenu {...props()} />);
    openMenu();
    fireEvent.click(await screen.findByLabelText('Shutdown'));
    fireEvent.click(screen.getByText('Shut down'));
    expect(await screen.findByText(/Could not shut down/)).toBeInTheDocument();
    expect(screen.getByText('Try again')).toBeInTheDocument();
  });
});
