import React from 'react';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../apps/appsApi', () => ({
  fetchCatalog: vi.fn(),
  installApp: vi.fn(),
  updateApp: vi.fn(),
  getInstallStatus: vi.fn(),
}));
import { fetchCatalog, installApp, updateApp, getInstallStatus } from '../apps/appsApi';
vi.mock('../lib/aboutApi', () => ({ fetchEnginePreflight: vi.fn(), requestEngineReclaim: vi.fn() }));
import { fetchEnginePreflight, requestEngineReclaim } from '../lib/aboutApi';
import AppsMarketplace, { pollInstallStatus } from '../components/AppsMarketplace';

// Minimal fake WebSocket — jsdom doesn't implement a real one, and the
// component now opens /ws/apps/install-status on mount. Tests that don't
// care about it just let it sit idle (never .onmessage'd); tests that do
// grab the latest instance and fire messages manually.
class FakeWebSocket {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    FakeWebSocket.instances.push(this);
  }
  send() {}
  close() { this.readyState = 3; this.onclose?.(); }
}
FakeWebSocket.instances = [];
vi.stubGlobal('WebSocket', FakeWebSocket);

const CATALOG = {
  apps: [
    {
      id: 'git', name: 'Git + GitHub CLI', description: 'git & gh', icon: 'git-branch',
      repo: 'tekflox/aw-app-git', ref: 'v0.2.0', version: '0.2.0', has_config: true, tags: ['git', 'github'],
      publisher: 'TekFlox', resource_estimate: { cpu: 'low', memory: 'low', disk: 'low' },
      what_you_get: { mcp_tools: [], ui_screens: ['Git & GitHub CLI', 'Git'], commands: ['git', 'gh'] },
    },
    {
      id: 'essentials', name: 'Essentials', description: 'cli tools', icon: 'terminal',
      repo: 'tekflox/aw-app-essentials', ref: 'master', version: '0.1.0', has_config: false, tags: ['cli', 'networking'],
      publisher: 'TekFlox', resource_estimate: { cpu: 'low', memory: 'low', disk: 'low' },
      what_you_get: { mcp_tools: [], ui_screens: [], commands: ['telnet', 'ping', 'curl'] },
    },
  ],
};

describe('AppsMarketplace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear(); // AppsMarketplace now seeds `catalog` from the shared apps cache
    FakeWebSocket.instances = [];
    // default: no background install already in flight for any app (the
    // reload-mid-install resume effect probes every non-installed app).
    getInstallStatus.mockRejectedValue(new Error('no such job'));
    fetchEnginePreflight.mockResolvedValue(null); // no desktop bridge unless a test says otherwise
  });

  it('lists catalog apps, installs one via the async flow, and polls to completion', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    installApp.mockResolvedValue({ app_id: 'git', status: 'installing' });
    // 1st call: the mount-time resume probe (no job yet) → reject (default).
    // 2nd call: the post-install poll → resolves "installed".
    getInstallStatus
      .mockRejectedValueOnce(new Error('no such job'))
      .mockResolvedValue({ app_id: 'git', status: 'installed' });
    const onInstalled = vi.fn();

    render(<AppsMarketplace installedApps={[{ slug: 'essentials', version: '0.1.0' }]} onInstalled={onInstalled} onClose={() => {}} />);

    // both catalog apps listed
    expect(await screen.findByText('Git + GitHub CLI')).toBeInTheDocument();
    expect(screen.getByText('Essentials')).toBeInTheDocument();
    // already-installed one (up to date) shows "Installed", not a button
    expect(screen.getByText('Installed')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    // Install button shows "Installing…" while polling, not a bare error.
    expect(await screen.findByRole('button', { name: 'Installing…' })).toBeInTheDocument();
    await waitFor(() => expect(installApp).toHaveBeenCalledWith(
      // No `signed` — trust is derived server-side from catalog membership,
      // so asserting the client sends it would lock in the wrong contract.
      { repo: 'tekflox/aw-app-git', ref: 'v0.2.0', app_id: 'git' },
    ));
    await waitFor(() => expect(getInstallStatus).toHaveBeenCalledWith('git'));
    await waitFor(() => expect(onInstalled).toHaveBeenCalledWith(expect.objectContaining({ id: 'git' })));
  });

  it('shows a checking state, not Install, while installedApps is still unknown (null)', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    render(<AppsMarketplace installedApps={null} onInstalled={vi.fn()} onClose={() => {}} />);

    expect(await screen.findByText('Git + GitHub CLI')).toBeInTheDocument();
    // no Install button anywhere while the installed set is unknown — it
    // would otherwise offer to install an app that may already be there.
    expect(screen.queryByRole('button', { name: 'Install' })).not.toBeInTheDocument();
    expect(screen.getAllByText('Checking…')).toHaveLength(2);
  });

  it('does not block on the long install request — shows the real backend error, not "Failed to fetch"', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    installApp.mockResolvedValue({ app_id: 'git', status: 'installing' });
    getInstallStatus.mockResolvedValue({ app_id: 'git', status: 'failed', error: 'apt install git gh failed: exit 1' });
    render(<AppsMarketplace installedApps={[]} onInstalled={vi.fn()} onClose={() => {}} />);

    const installButtons = await screen.findAllByRole('button', { name: 'Install' });
    fireEvent.click(installButtons[0]);
    const modal = await screen.findByRole('alertdialog', { name: 'Action failed' });
    expect(modal).toHaveFocus();
    expect(within(modal).getByTestId('appmkt-error')).toHaveTextContent('apt install git gh failed: exit 1');
  });

  it('surfaces a rejected install call without crashing the panel', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    installApp.mockRejectedValue(new Error('clone failed'));
    render(<AppsMarketplace installedApps={[]} onInstalled={vi.fn()} onClose={() => {}} />);

    const installButtons = await screen.findAllByRole('button', { name: 'Install' });
    fireEvent.click(installButtons[0]);
    const modal = await screen.findByRole('alertdialog', { name: 'Action failed' });
    expect(within(modal).getByTestId('appmkt-error')).toHaveTextContent('clone failed');
    fireEvent.keyDown(modal, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: 'Action failed' })).not.toBeInTheDocument());
  });

  it('recovers from a dropped "Failed to fetch" if the update actually succeeded server-side', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    updateApp.mockRejectedValue(new TypeError('Failed to fetch'));
    // Keyed by slug, not call order — the mount-time resume-probe also calls
    // getInstallStatus (for 'git', not installed in this test) before the
    // update button is ever clicked, and would otherwise consume a plain
    // mockResolvedValueOnce/mockRejectedValueOnce meant for 'essentials'.
    getInstallStatus.mockImplementation((slug) => {
      if (slug !== 'essentials') return Promise.reject(new Error('no such job'));
      return Promise.resolve({ app_id: 'essentials', status: 'installed' });
    });
    const onInstalled = vi.fn();

    render(<AppsMarketplace
      installedApps={[{ slug: 'essentials', version: '0.0.9' }]}
      onInstalled={onInstalled}
      onClose={() => {}}
    />);

    const updateButton = await screen.findByRole('button', { name: 'Update to v0.1.0' });
    fireEvent.click(updateButton);

    // No error modal — the dropped POST didn't actually fail, so it's
    // treated as success once the recovery poll confirms "installed".
    await waitFor(() => expect(onInstalled).toHaveBeenCalledWith(expect.objectContaining({ id: 'essentials' })));
    expect(screen.queryByRole('alertdialog', { name: 'Action failed' })).not.toBeInTheDocument();
  });

  it('shows a detailed, dismissable error (with hint) when a dropped connection genuinely did not recover', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    updateApp.mockRejectedValue(new TypeError('Failed to fetch'));
    getInstallStatus.mockImplementation((slug) => {
      if (slug !== 'essentials') return Promise.reject(new Error('no such job'));
      return Promise.reject(new TypeError('Failed to fetch'));
    });

    render(<AppsMarketplace installedApps={[{ slug: 'essentials', version: '0.0.9' }]} onInstalled={vi.fn()} onClose={() => {}} />);

    const updateButton = await screen.findByRole('button', { name: 'Update to v0.1.0' });
    // The recovery poll now retries transient failures with backoff before
    // giving up, so let fake time run past the retry budget.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(updateButton);
    await vi.advanceTimersByTimeAsync(60000);
    vi.useRealTimers();

    const modal = await screen.findByRole('alertdialog', { name: 'Action failed' });
    expect(within(modal).getByTestId('appmkt-error')).toHaveTextContent('Failed to fetch');
    expect(within(modal).getByTestId('appmkt-error-hint')).toHaveTextContent('connection dropped');
    expect(within(modal).getByTestId('appmkt-error-detail')).toHaveTextContent('Failed to fetch');
  });

  it('resumes watching an install still in progress after a reload (polling fallback)', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    getInstallStatus.mockImplementation((slug) => {
      if (slug !== 'git') return Promise.reject(new Error('no such job'));
      return Promise.resolve({ app_id: 'git', status: 'installing' });
    });
    const onInstalled = vi.fn();
    render(<AppsMarketplace installedApps={[{ slug: 'essentials', version: '0.1.0' }]} onInstalled={onInstalled} onClose={() => {}} />);

    // no click — the resume effect alone should show "Installing…" for git.
    expect(await screen.findByRole('button', { name: 'Installing…' })).toBeInTheDocument();

    getInstallStatus.mockImplementation((slug) => slug === 'git'
      ? Promise.resolve({ app_id: 'git', status: 'installed' })
      : Promise.reject(new Error('no such job')));
    // the poll loop is on a 2s interval — give it enough real time to tick.
    await waitFor(() => expect(onInstalled).toHaveBeenCalledWith(expect.objectContaining({ id: 'git' })),
      { timeout: 3000 });
  });

  it('resumes an in-progress install instantly via the install-status WebSocket, surviving a refresh', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    const onInstalled = vi.fn();
    render(<AppsMarketplace installedApps={[{ slug: 'essentials', version: '0.1.0' }]} onInstalled={onInstalled} onClose={() => {}} />);
    await screen.findByText('Git + GitHub CLI');

    // The socket opens in an effect keyed on the catalog; under CI load the
    // catalog text can paint before that effect's socket exists.
    await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
    const ws = FakeWebSocket.instances.at(-1);
    expect(ws.url).toContain('/ws/apps/install-status');

    // Server replays the in-flight job on connect — no click needed.
    ws.onmessage({ data: JSON.stringify({ type: 'app_install_status', job: { app_id: 'git', status: 'installing' } }) });
    expect(await screen.findByRole('button', { name: 'Installing…' })).toBeInTheDocument();

    // Live push reports completion.
    ws.onmessage({ data: JSON.stringify({ type: 'app_install_status', job: { app_id: 'git', status: 'installed' } }) });
    await waitFor(() => expect(onInstalled).toHaveBeenCalledWith(expect.objectContaining({ id: 'git' })));
    expect(screen.queryByRole('button', { name: 'Installing…' })).not.toBeInTheDocument();
  });

  it('stops reconnecting and signals a session-expired state on a 4401 close, instead of hot-looping forever', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    const onFail = vi.fn();
    window.addEventListener('aw-auth-failed', onFail);
    render(<AppsMarketplace installedApps={[]} onInstalled={vi.fn()} onClose={() => {}} />);
    await screen.findByText('Git + GitHub CLI');

    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances.at(-1);

    // IdentityGuard closed the socket because this workspace session's
    // token is bad/expired — the fix must NOT open a new WebSocket to
    // retry against that same wall, and must tell the rest of the app.
    ws.onclose({ code: 4401 });

    expect(onFail).toHaveBeenCalledTimes(1);
    // Give the old fixed 5s retry a chance to fire if the fix regressed.
    await new Promise((r) => setTimeout(r, 0));
    expect(FakeWebSocket.instances).toHaveLength(1);

    window.removeEventListener('aw-auth-failed', onFail);
  });

  it('still reconnects on an ordinary transport close (not an auth code)', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    vi.useFakeTimers();
    render(<AppsMarketplace installedApps={[]} onInstalled={vi.fn()} onClose={() => {}} />);
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));

    const ws = FakeWebSocket.instances.at(-1);
    ws.onclose({ code: 1006 });

    await vi.advanceTimersByTimeAsync(5000);
    expect(FakeWebSocket.instances.length).toBeGreaterThan(1);
    vi.useRealTimers();
  });

  it('shows an Update button (not "Installed") when the installed version is behind the catalog', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    render(<AppsMarketplace installedApps={[{ slug: 'git', version: '0.1.0' }, { slug: 'essentials', version: '0.1.0' }]} onInstalled={vi.fn()} onClose={() => {}} />);

    await screen.findByText('Git + GitHub CLI');
    // git: installed 0.1.0, catalog 0.2.0 → outdated
    expect(screen.getByRole('button', { name: 'Update to v0.2.0' })).toBeInTheDocument();
    // essentials: installed 0.1.0, catalog 0.1.0 → up to date
    expect(screen.getByText('Installed')).toBeInTheDocument();
  });

  it('clicking Update POSTs /api/apps/{slug}/update and polls to completion (app-update-mechanism ADR)', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    updateApp.mockResolvedValue({ app_id: 'git', status: 'installing' });
    getInstallStatus.mockRejectedValueOnce(new Error('no such job')).mockResolvedValue({ app_id: 'git', status: 'installed' });
    const onInstalled = vi.fn();

    render(<AppsMarketplace installedApps={[{ slug: 'git', version: '0.1.0' }]} onInstalled={onInstalled} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Update to v0.2.0' }));

    expect(await screen.findByRole('button', { name: 'Updating…' })).toBeInTheDocument();
    await waitFor(() => expect(updateApp).toHaveBeenCalledWith('git'));
    await waitFor(() => expect(onInstalled).toHaveBeenCalledWith(expect.objectContaining({ id: 'git' })));
  });

  it('filters apps by name, description, and tag as the user types', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    render(<AppsMarketplace installedApps={[]} onInstalled={vi.fn()} onClose={() => {}} />);
    await screen.findByText('Git + GitHub CLI');

    const search = screen.getByLabelText('Search apps');

    // match by name
    fireEvent.change(search, { target: { value: 'github' } });
    expect(screen.getByText('Git + GitHub CLI')).toBeInTheDocument();
    expect(screen.queryByText('Essentials')).not.toBeInTheDocument();

    // match by description (case-insensitive, partial)
    fireEvent.change(search, { target: { value: 'CLI TOOLS' } });
    expect(screen.getByText('Essentials')).toBeInTheDocument();
    expect(screen.queryByText('Git + GitHub CLI')).not.toBeInTheDocument();

    // match by tag
    fireEvent.change(search, { target: { value: 'networking' } });
    expect(screen.getByText('Essentials')).toBeInTheDocument();
    expect(screen.queryByText('Git + GitHub CLI')).not.toBeInTheDocument();

    // no match -> empty state
    fireEvent.change(search, { target: { value: 'nonexistent-xyz' } });
    expect(screen.getByText('nenhum app encontrado')).toBeInTheDocument();

    // clearing restores the full list
    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getByText('Git + GitHub CLI')).toBeInTheDocument();
    expect(screen.getByText('Essentials')).toBeInTheDocument();
  });

  it('shows publisher and resource badges on each card', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    render(<AppsMarketplace installedApps={[]} onInstalled={vi.fn()} onClose={() => {}} />);
    await screen.findByText('Git + GitHub CLI');

    expect(screen.getAllByText('by TekFlox')).toHaveLength(2);
    expect(screen.getAllByLabelText('Resource estimate')).toHaveLength(2);
  });

  it('opens a detailed view on click with publisher, resources, and What you get, then goes back', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    render(<AppsMarketplace installedApps={[{ slug: 'essentials', version: '0.1.0' }]} onInstalled={vi.fn()} onClose={() => {}} />);
    await screen.findByText('Git + GitHub CLI');

    fireEvent.click(screen.getByText('Git + GitHub CLI'));

    expect(await screen.findByText('What you get')).toBeInTheDocument();
    expect(screen.getByText('by TekFlox')).toBeInTheDocument();
    expect(screen.getByText('git')).toBeInTheDocument();
    expect(screen.getByText('gh')).toBeInTheDocument();
    expect(screen.getAllByText('Git & GitHub CLI').length).toBeGreaterThan(0);
    // essentials was pre-installed, but git wasn't — still shows the Install button
    expect(screen.getByRole('button', { name: 'Install' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '← Back' }));
    expect(screen.queryByText('What you get')).not.toBeInTheDocument();
    expect(screen.getByText('Essentials')).toBeInTheDocument();
  });

  it('opens straight to the detail view when initialAppId is set (the settings-window "More" flow)', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    render(
      <AppsMarketplace
        installedApps={[{ slug: 'essentials', version: '0.1.0' }]}
        onInstalled={vi.fn()}
        onClose={() => {}}
        initialAppId="essentials"
      />,
    );
    expect(await screen.findByText('What you get')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Essentials' })).toBeInTheDocument();
  });

  it('shows Uninstall in the detail view for an already-installed app', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    render(<AppsMarketplace installedApps={[{ slug: 'essentials', version: '0.1.0' }]} onInstalled={vi.fn()} onClose={() => {}} />);
    await screen.findByText('Essentials');

    fireEvent.click(screen.getByText('Essentials'));
    expect(await screen.findByText('What you get')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Uninstall Essentials' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Install' })).not.toBeInTheDocument();
  });

  it('shows "Other Releases" next to Uninstall for an installed app and calls onOtherReleases', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    const onOtherReleases = vi.fn();
    render(
      <AppsMarketplace
        installedApps={[{ slug: 'essentials', version: '0.1.0' }]}
        onInstalled={vi.fn()}
        onClose={() => {}}
        onOtherReleases={onOtherReleases}
      />,
    );
    await screen.findByText('Essentials');
    fireEvent.click(screen.getByText('Essentials'));

    const btn = await screen.findByRole('button', { name: 'Other Releases' });
    fireEvent.click(btn);
    expect(onOtherReleases).toHaveBeenCalledWith(expect.objectContaining({ id: 'essentials' }));
  });

  it('omits "Other Releases" for an app that is not installed', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    render(
      <AppsMarketplace
        installedApps={[{ slug: 'essentials', version: '0.1.0' }]}
        onInstalled={vi.fn()}
        onClose={() => {}}
        onOtherReleases={vi.fn()}
      />,
    );
    await screen.findByText('Git + GitHub CLI');
    fireEvent.click(screen.getByText('Git + GitHub CLI'));

    await screen.findByRole('button', { name: 'Install' });
    expect(screen.queryByRole('button', { name: 'Other Releases' })).toBeNull();
  });

  it('shows a Settings button for an installed app with has_config and calls onConfig with the installed app row', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    const onConfig = vi.fn();
    const installedGit = { slug: 'git', version: '0.2.0', has_config: true };
    render(
      <AppsMarketplace
        installedApps={[installedGit]}
        onInstalled={vi.fn()}
        onClose={() => {}}
        onConfig={onConfig}
      />,
    );
    await screen.findByText('Git + GitHub CLI');
    fireEvent.click(screen.getByText('Git + GitHub CLI'));

    const btn = await screen.findByRole('button', { name: 'Settings' });
    fireEvent.click(btn);
    expect(onConfig).toHaveBeenCalledWith(installedGit);
  });

  it('omits the Settings button for an installed app without has_config', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    render(
      <AppsMarketplace
        installedApps={[{ slug: 'essentials', version: '0.1.0', has_config: false }]}
        onInstalled={vi.fn()}
        onClose={() => {}}
        onConfig={vi.fn()}
      />,
    );
    await screen.findByText('Essentials');
    fireEvent.click(screen.getByText('Essentials'));

    await screen.findByRole('button', { name: 'Uninstall Essentials' });
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
  });

  it('omits the Settings button for a catalog app that is not installed', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    render(
      <AppsMarketplace
        installedApps={[]}
        onInstalled={vi.fn()}
        onClose={() => {}}
        onConfig={vi.fn()}
      />,
    );
    await screen.findByText('Git + GitHub CLI');
    fireEvent.click(screen.getByText('Git + GitHub CLI'));

    await screen.findByRole('button', { name: 'Install' });
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
  });

  it('calls onUninstall from the installed app detail action', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    const onUninstall = vi.fn().mockResolvedValue({});
    render(
      <AppsMarketplace
        installedApps={[{ slug: 'essentials', version: '0.1.0' }]}
        onInstalled={vi.fn()}
        onUninstall={onUninstall}
        onClose={() => {}}
      />,
    );
    await screen.findByText('Essentials');

    fireEvent.click(screen.getByText('Essentials'));
    fireEvent.click(await screen.findByRole('button', { name: 'Uninstall Essentials' }));

    await waitFor(() => expect(onUninstall).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'essentials', name: 'Essentials' }),
    ));
  });

  it('treats app_id from the installed registry as installed', async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    render(<AppsMarketplace installedApps={[{ app_id: 'git', version: '0.2.0' }]} onInstalled={vi.fn()} onClose={() => {}} />);

    await screen.findByText('Git + GitHub CLI');
    fireEvent.click(screen.getByText('Git + GitHub CLI'));
    expect(screen.getByRole('button', { name: 'Uninstall Git + GitHub CLI' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Install' })).not.toBeInTheDocument();
  });
});

describe('AppsMarketplace install readiness (desktop bridge)', () => {
  const LOW = {
    ok: false, code: 'engine_low_space',
    message: 'This workspace has 4 GB of storage left and apps need at least 10 GB to install safely. Free up space, then try again.',
    action: { kind: 'free_up_space', label: 'Free up space' },
  };
  const open = async () => {
    fetchCatalog.mockResolvedValue(CATALOG);
    installApp.mockResolvedValue({ app_id: 'git', status: 'installing' });
    getInstallStatus.mockRejectedValueOnce(new Error('no job')).mockRejectedValueOnce(new Error('no job'));
    render(<AppsMarketplace installedApps={[]} onInstalled={vi.fn()} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('Git + GitHub CLI')).toBeTruthy());
    fireEvent.click(screen.getAllByRole('button', { name: /^install/i })[0]);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    FakeWebSocket.instances = [];
    getInstallStatus.mockRejectedValue(new Error('no such job'));
    fetchEnginePreflight.mockResolvedValue(null);
  });

  it('a failing preflight shows its message and the Free up space action INSTEAD of starting the install', async () => {
    fetchEnginePreflight.mockResolvedValue(LOW);
    await open();
    await waitFor(() => expect(screen.getByTestId('appmkt-gate-message').textContent).toBe(LOW.message));
    expect(screen.getByTestId('appmkt-gate-free').textContent).toBe('Free up space');
    expect(installApp).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/podman|\bVM\b|container|\bengine\b|image/i);
  });

  it('no bridge (null) means the install starts exactly as before', async () => {
    fetchEnginePreflight.mockResolvedValue(null);
    await open();
    await waitFor(() => expect(installApp).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('appmkt-gate-modal')).toBeNull();
  });

  it('a passing preflight installs normally', async () => {
    fetchEnginePreflight.mockResolvedValue({ ok: true });
    await open();
    await waitFor(() => expect(installApp).toHaveBeenCalledTimes(1));
  });

  it('Free up space reclaims, re-checks, and then continues the install the user asked for', async () => {
    fetchEnginePreflight.mockResolvedValueOnce(LOW).mockResolvedValueOnce({ ok: true }).mockResolvedValue({ ok: true });
    requestEngineReclaim.mockResolvedValue({ status: 200, body: { ok: true, freed_bytes: 18e9, message: 'Freed up 17 GB.' } });
    await open();
    fireEvent.click(await screen.findByTestId('appmkt-gate-free'));
    await waitFor(() => expect(requestEngineReclaim).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(installApp).toHaveBeenCalledTimes(1));
    expect(installApp.mock.calls[0][0]).toMatchObject({ app_id: 'git' });
    expect(screen.queryByTestId('appmkt-gate-modal')).toBeNull();
  });

  it('still low after freeing keeps the gate with the new message and does not install', async () => {
    fetchEnginePreflight.mockResolvedValue(LOW);
    requestEngineReclaim.mockResolvedValue({ status: 200, body: { ok: true, message: 'Freed up space.' } });
    await open();
    fireEvent.click(await screen.findByTestId('appmkt-gate-free'));
    await waitFor(() => expect(screen.getByTestId('appmkt-gate-note').textContent).toBe('Freed up space.'));
    expect(installApp).not.toHaveBeenCalled();
    expect(screen.getByTestId('appmkt-gate-free')).toBeTruthy();
  });

  it('Try again stays next to Free up space, so a recheck works after space was freed elsewhere', async () => {
    fetchEnginePreflight.mockResolvedValueOnce(LOW).mockResolvedValue({ ok: true });
    await open();
    await screen.findByTestId('appmkt-gate-free');
    fireEvent.click(screen.getByTestId('appmkt-gate-retry'));
    await waitFor(() => expect(installApp).toHaveBeenCalledTimes(1));
  });

  it('a bridge failure keeps the install blocked with a retryable gate', async () => {
    fetchEnginePreflight.mockResolvedValueOnce({ ok: false, code: 'bridge_error', message: 'We could not check. Try again.', action: { kind: 'retry', label: 'Try again' } }).mockResolvedValue({ ok: true });
    await open();
    await screen.findByTestId('appmkt-gate-retry');
    expect(installApp).not.toHaveBeenCalled();
    expect(screen.queryByTestId('appmkt-gate-action')).toBeNull();
    fireEvent.click(screen.getByTestId('appmkt-gate-retry'));
    await waitFor(() => expect(installApp).toHaveBeenCalledTimes(1));
  });

  it('focus moves into the gate, Tab stays inside, Escape closes, and focus returns to Install', async () => {
    fetchEnginePreflight.mockResolvedValue(LOW);
    fetchCatalog.mockResolvedValue(CATALOG);
    render(<AppsMarketplace installedApps={[]} onInstalled={vi.fn()} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('Git + GitHub CLI')).toBeTruthy());
    const install = screen.getAllByRole('button', { name: /^install/i })[0];
    install.focus();
    fireEvent.click(install);
    const modal = await screen.findByTestId('appmkt-gate-modal');
    await waitFor(() => expect(document.activeElement).toBe(modal));
    const close = screen.getByTestId('appmkt-gate-close');
    close.focus();
    const tab = fireEvent.keyDown(close, { key: 'Tab' });
    expect(tab).toBe(false); // prevented: wrapped to the first button instead of leaving
    expect(document.activeElement).toBe(screen.getByTestId('appmkt-gate-free'));
    fireEvent.keyDown(modal, { key: 'Escape' });
    expect(screen.queryByTestId('appmkt-gate-modal')).toBeNull();
    expect(document.activeElement).toBe(install);
  });

  it('closing the Marketplace while the readiness check is pending never starts the install', async () => {
    let release;
    fetchEnginePreflight.mockReturnValue(new Promise((r) => { release = r; }));
    fetchCatalog.mockResolvedValue(CATALOG);
    const view = render(<AppsMarketplace installedApps={[]} onInstalled={vi.fn()} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('Git + GitHub CLI')).toBeTruthy());
    fireEvent.click(screen.getAllByRole('button', { name: /^install/i })[0]);
    await waitFor(() => expect(fetchEnginePreflight).toHaveBeenCalled());
    view.unmount();
    release({ ok: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(installApp).not.toHaveBeenCalled();
  });

  it('works under React Strict Mode (the mount guard survives setup, cleanup, setup)', async () => {
    fetchEnginePreflight.mockResolvedValue(LOW);
    fetchCatalog.mockResolvedValue(CATALOG);
    render(<React.StrictMode><AppsMarketplace installedApps={[]} onInstalled={vi.fn()} onClose={() => {}} /></React.StrictMode>);
    await waitFor(() => expect(screen.getByText('Git + GitHub CLI')).toBeTruthy());
    fireEvent.click(screen.getAllByRole('button', { name: /^install/i })[0]);
    await screen.findByTestId('appmkt-gate-modal');
  });

  it('a failed reclaim shows plain copy and keeps the action', async () => {
    fetchEnginePreflight.mockResolvedValue(LOW);
    requestEngineReclaim.mockResolvedValue({ status: 409, body: { error: 'busy' } });
    await open();
    fireEvent.click(await screen.findByTestId('appmkt-gate-free'));
    await waitFor(() => expect(screen.getByTestId('appmkt-gate-note').textContent).toMatch(/Couldn't free up space/));
    expect(installApp).not.toHaveBeenCalled();
  });

  it('a non-space failure shows the corrective action as text and a Try again button that re-checks', async () => {
    fetchEnginePreflight.mockResolvedValueOnce({
      ok: false, code: 'engine_pull_failed', message: "Couldn't reach the download service. Check your internet connection, then try again.",
      action: { kind: 'check_connection', label: 'Try again' },
    }).mockResolvedValue({ ok: true });
    await open();
    await screen.findByTestId('appmkt-gate-retry');
    expect(screen.queryByTestId('appmkt-gate-free')).toBeNull();
    fireEvent.click(screen.getByTestId('appmkt-gate-retry'));
    await waitFor(() => expect(installApp).toHaveBeenCalledTimes(1));
  });
});

describe('pollInstallStatus transient failures', () => {
  beforeEach(() => { vi.useFakeTimers(); getInstallStatus.mockReset(); });
  afterEach(() => { vi.useRealTimers(); });

  it('keeps polling through dropped checks and resolves on installed', async () => {
    getInstallStatus
      .mockRejectedValueOnce(new Error('502 Bad Gateway'))
      .mockRejectedValueOnce(new Error('502 Bad Gateway'))
      .mockResolvedValueOnce({ status: 'installed' });
    const p = pollInstallStatus('git', { current: true });
    await vi.advanceTimersByTimeAsync(60000);
    await expect(p).resolves.toMatchObject({ status: 'installed' });
    expect(getInstallStatus).toHaveBeenCalledTimes(3);
  });

  it('gives up with a clear message after repeated failures', async () => {
    getInstallStatus.mockRejectedValue(new Error('502 Bad Gateway'));
    const p = pollInstallStatus('git', { current: true });
    const assertion = expect(p).rejects.toThrow(/Lost contact with the workspace.*502 Bad Gateway/);
    await vi.advanceTimersByTimeAsync(120000);
    await assertion;
    expect(getInstallStatus).toHaveBeenCalledTimes(5);
  });

  it('does not retry a definitive 4xx answer', async () => {
    const err = Object.assign(new Error('git not installed'), { status: 404 });
    getInstallStatus.mockRejectedValue(err);
    const p = pollInstallStatus('git', { current: true });
    const assertion = expect(p).rejects.toBe(err);
    await vi.advanceTimersByTimeAsync(60000);
    await assertion;
    expect(getInstallStatus).toHaveBeenCalledTimes(1);
  });

  it('stops retrying once the WebSocket confirmed the outcome', async () => {
    getInstallStatus.mockRejectedValue(Object.assign(new Error('502'), { status: 502 }));
    const settled = { current: new Map() };
    const p = pollInstallStatus('git', { current: true }, settled);
    await vi.advanceTimersByTimeAsync(2500);
    settled.current.set('git', { status: 'installed' });
    await vi.advanceTimersByTimeAsync(60000);
    await expect(p).resolves.toMatchObject({ status: 'installed' });
    expect(getInstallStatus.mock.calls.length).toBeLessThan(5);
  });
});
