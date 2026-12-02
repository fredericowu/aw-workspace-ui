import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../auth', () => ({ apiFetch: vi.fn() }));

import { apiFetch } from '../auth';
import TcpProxyTab from '../components/TcpProxyTab';

// Fake of core's generic settings KV (src/api/app.py get_setting/put_setting):
// GET -> {key, value}; PUT stores the body as `value`, returns {key, value, schema}.
let row;
function kv() {
  apiFetch.mockImplementation(async (_url, opts) => {
    if (opts?.method === 'PUT') {
      row = JSON.parse(opts.body);
      return { ok: true, json: async () => ({ key: 'aw', value: row, schema: {} }) };
    }
    return { ok: true, json: async () => ({ key: 'aw', value: row }) };
  });
}

describe('General/TCP Proxy save keeps the stored document unwrapped', () => {
  beforeEach(() => {
    row = { components: { web: { port: 1 } }, tcp_proxies: [{ name: 'rdp', proxy_host: 'a', src_port: 1, dst_port: 2, enabled: true }] };
    kv();
  });

  it('monolith doc that happens to contain key/value fields is not unwrapped', async () => {
    const { unwrapAwConfig } = await import('../hooks/useComponentStatus');
    const doc = { key: 'aw', value: { tz: 'UTC' }, components: { web: {} }, public_url: 'x' };
    expect(unwrapAwConfig(doc)).toBe(doc);
  });

  it('saves twice without nesting the envelope or dropping other keys', async () => {
    for (let i = 0; i < 2; i++) {
      const { unmount } = render(<TcpProxyTab />);
      await screen.findByText('TCP Proxy');
      const port = screen.getAllByRole('spinbutton')[1];
      fireEvent.change(port, { target: { value: String(20 + i) } });
      fireEvent.click(screen.getByText('Save'));
      await waitFor(() => expect(screen.getByText(/^Saved/)).toBeTruthy());
      unmount();
      expect(row.key).toBeUndefined();
      expect(row.value).toBeUndefined();
      expect(row.components).toEqual({ web: { port: 1 } });
      expect(row.tcp_proxies).toHaveLength(1);
      expect(row.tcp_proxies[0].dst_port).toBe(20 + i);
    }
  });
});
