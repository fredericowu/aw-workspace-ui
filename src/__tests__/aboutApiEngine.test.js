import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../auth', () => ({ apiFetch: vi.fn() }));
vi.mock('../apiBase', () => ({ isWorkspaceSpa: () => false, workspaceSlug: () => null, centralApiUrl: (p) => p }));
import { fetchEnginePreflight, requestEngineReclaim } from '../lib/aboutApi';

const res = (body, { status = 200, type = 'application/json' } = {}) => ({
  ok: status < 400, status, headers: { get: () => type }, json: async () => body,
});

beforeEach(() => { global.fetch = vi.fn(); });

describe('fetchEnginePreflight', () => {
  it('returns the bridge result as is', async () => {
    global.fetch.mockResolvedValue(res({ ok: false, code: 'engine_low_space', message: 'm' }));
    expect(await fetchEnginePreflight()).toEqual({ ok: false, code: 'engine_low_space', message: 'm' });
    expect(global.fetch.mock.calls[0][0]).toBe('/desktop/v1/engine/preflight');
  });
  it.each([
    ['the SPA html fallback of a non-desktop host', res('<html>', { type: 'text/html' })],
    ['a 404 from an older desktop', res({ error: 'not_found' }, { status: 404 })],
    ['a body that is not a preflight result', res({ kind: 'aw-desktop' })],
  ])('is null (no behaviour change) for %s', async (_n, r) => {
    global.fetch.mockResolvedValue(r);
    expect(await fetchEnginePreflight()).toBeNull();
  });
  it('a bridge 500 (handler failed) is a retryable refusal, never "no bridge"', async () => {
    global.fetch.mockResolvedValue(res({ ok: false, error: 'desktop_bridge_failed' }, { status: 500 }));
    const r = await fetchEnginePreflight();
    expect(r).toMatchObject({ ok: false, code: 'bridge_error', action: { kind: 'retry' } });
    expect(r.message).not.toMatch(/podman|\bVM\b|container|engine|image/i);
  });
  it('a 5xx with a non-JSON body (an edge error page) is still "no bridge"', async () => {
    global.fetch.mockResolvedValue(res('<html>', { status: 502, type: 'text/html' }));
    expect(await fetchEnginePreflight()).toBeNull();
  });
  it('is null when the request itself fails', async () => {
    global.fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await fetchEnginePreflight()).toBeNull();
  });
});

describe('requestEngineReclaim', () => {
  it('POSTs JSON and resolves status and body', async () => {
    global.fetch.mockResolvedValue(res({ ok: true, freed_bytes: 5 }));
    expect(await requestEngineReclaim()).toEqual({ status: 200, body: { ok: true, freed_bytes: 5 } });
    const [url, opts] = global.fetch.mock.calls[0];
    expect(url).toBe('/desktop/v1/engine/reclaim');
    expect(opts.method).toBe('POST');
    expect(opts.headers['content-type']).toBe('application/json');
  });
  it('resolves a status 0 instead of throwing when the bridge is unreachable', async () => {
    global.fetch.mockRejectedValue(new TypeError('x'));
    expect(await requestEngineReclaim()).toEqual({ status: 0, body: {} });
  });
});
