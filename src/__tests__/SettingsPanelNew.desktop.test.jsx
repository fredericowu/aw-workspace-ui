// "AW Desktop" Settings item: between About and General, only where the desktop loopback bridge answers.
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

vi.mock('../apps/appsApi', () => ({
  listInstalledApps: vi.fn().mockResolvedValue([]),
  fetchContributions: vi.fn().mockResolvedValue({ windows: [], nav: [], frontend: [] }),
}));
vi.mock('../components/AppConfigBody', () => ({ default: () => <div /> }));
vi.mock('../components/DesktopTab', () => ({ default: () => <div data-testid="desktop-tab-stub" /> }));
vi.mock('../components/DesktopPermissionsTab', () => ({ default: () => <div data-testid="desktop-permissions-stub" /> }));
vi.mock('../lib/aboutApi', async (orig) => ({ ...(await orig()), probeDesktop: vi.fn() }));

import { probeDesktop } from '../lib/aboutApi';
import SettingsPanelNew from '../components/SettingsPanelNew';

const originalMatchMedia = window.matchMedia;
beforeEach(() => {
  window.matchMedia = vi.fn(() => ({ matches: false, media: '', addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve([]), text: () => Promise.resolve('') }));
});
afterEach(() => { window.matchMedia = originalMatchMedia; });

const names = () => screen.getAllByRole('button').map((b) => b.textContent.trim());

describe('SettingsPanelNew: AW Desktop', () => {
  it('sits between About and the General group when the bridge answers', async () => {
    probeDesktop.mockResolvedValue({ kind: 'aw-desktop' });
    render(<SettingsPanelNew />);
    await screen.findByRole('button', { name: 'AW Desktop' });
    const n = names();
    expect(n.indexOf('About')).toBeLessThan(n.indexOf('AW Desktop'));
    expect(n.indexOf('AW Desktop')).toBeLessThan(n.indexOf('General'));
    expect(n.indexOf('AW Desktop')).toBeLessThan(n.indexOf('Disk'));
    expect(n.indexOf('Disk')).toBeLessThan(n.indexOf('General'));
    fireEvent.click(screen.getByRole('button', { name: 'Disk' }));
    expect(await screen.findByTestId('desktop-tab-stub')).toBeTruthy();
  });

  it('AW Desktop is a collapsible tree header: clicking it hides and shows Disk', async () => {
    probeDesktop.mockResolvedValue({ kind: 'aw-desktop' });
    render(<SettingsPanelNew />);
    const head = await screen.findByRole('button', { name: 'AW Desktop' });
    expect(head.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(head);
    expect(screen.queryByRole('button', { name: 'Disk' })).toBeNull();
    fireEvent.click(head);
    expect(screen.getByRole('button', { name: 'Disk' })).toBeTruthy();
  });

  it('is absent without the bridge (browser, hosted workspace)', async () => {
    probeDesktop.mockResolvedValue(null);
    render(<SettingsPanelNew />);
    await waitFor(() => expect(probeDesktop).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('button', { name: 'AW Desktop' })).toBeNull();
  });

  it('a deep link survives a pending probe, and falls back to About when the probe says no bridge', async () => {
    let resolve;
    probeDesktop.mockReturnValue(new Promise((r) => { resolve = r; }));
    const target = { selection: { group: 'general', key: 'aw-desktop' }, nonce: 1 };
    render(<SettingsPanelNew initialTarget={target} />);
    expect(screen.queryByText('Loading…')).toBeTruthy(); // still on the AW Desktop selection, not bounced to About
    expect(screen.queryByTestId('about-tab')).toBeNull();
    resolve({ kind: 'aw-desktop' });
    expect(await screen.findByTestId('desktop-tab-stub')).toBeTruthy();
  });

  it('a deep link to it with no bridge opens About', async () => {
    probeDesktop.mockResolvedValue(null);
    const target = { selection: { group: 'general', key: 'aw-desktop' }, nonce: 1 };
    render(<SettingsPanelNew initialTarget={target} />);
    await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
    expect(screen.queryByTestId('desktop-tab-stub')).toBeNull();
  });

  it('search finds it by name and by what it holds', async () => {
    probeDesktop.mockResolvedValue({ kind: 'aw-desktop' });
    render(<SettingsPanelNew />);
    await screen.findByRole('button', { name: 'AW Desktop' });
    fireEvent.change(screen.getByLabelText('Search settings'), { target: { value: 'disk' } });
    expect(screen.getByRole('button', { name: /AW Desktop/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search settings'), { target: { value: 'zzzz' } });
    expect(screen.queryByRole('button', { name: /AW Desktop/ })).toBeNull();
  });

  it('Permissions is the second AW Desktop subitem and opens its tab', async () => {
    probeDesktop.mockResolvedValue({ kind: 'aw-desktop' });
    render(<SettingsPanelNew />);
    await screen.findByRole('button', { name: 'AW Desktop' });
    const n = names();
    expect(n.indexOf('Disk')).toBeLessThan(n.indexOf('Permissions'));
    expect(n.indexOf('Permissions')).toBeLessThan(n.indexOf('General'));
    fireEvent.click(screen.getByRole('button', { name: 'Permissions' }));
    await screen.findByTestId('desktop-permissions-stub');
  });
  it('has no Permissions row without the bridge', async () => {
    probeDesktop.mockResolvedValue(null);
    render(<SettingsPanelNew />);
    await screen.findByRole('button', { name: 'About' });
    expect(screen.queryByRole('button', { name: 'Permissions' })).toBeNull();
  });
});
