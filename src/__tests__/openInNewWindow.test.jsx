import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import BasicWindow from '../components/BasicWindow';
import { openInNewWindowUrl } from '../apps/openInNewWindow';
import { findWindowSpec, findAppDefaultWindow } from '../apps/wireContributions';

const win = (stamp, app = 'notes') => ({
  id: `${app}.main`, app, title: 'Notes',
  body: { type: 'declarative', spec_data: { regions: [] } },
  ...(stamp === undefined ? {} : { open_in_new_window: stamp }),
});

afterEach(() => vi.restoreAllMocks());

describe('openInNewWindowUrl', () => {
  it('returns an absolute same-origin URL for a valid stamp', () => {
    const url = openInNewWindowUrl(win({ path: '/api/apps/notes/panel?x=1' }));
    expect(new URL(url).pathname).toBe('/api/apps/notes/panel');
    expect(new URL(url).search).toBe('?x=1');
  });

  it.each([
    ['no stamp', undefined],
    ['opt-out', false],
    ['null', null],
    ['another app', { path: '/api/apps/other/panel' }],
    ['prefix-only sibling', { path: '/api/apps/notesx/p' }],
    ['absolute foreign url', { path: 'https://evil.example/api/apps/notes/p' }],
    ['protocol-relative', { path: '//evil.example/api/apps/notes/p' }],
    ['dot-dot traversal', { path: '/api/apps/notes/../other/p' }],
    ['encoded traversal', { path: '/api/apps/notes/%2e%2e/other/p' }],
    ['javascript scheme', { path: 'javascript:alert(1)' }],
    ['non-string path', { path: 5 }],
  ])('returns null for %s', (_n, stamp) => {
    expect(openInNewWindowUrl(win(stamp))).toBeNull();
  });

  it('returns null when the window app is not a plain slug', () => {
    expect(openInNewWindowUrl(win({ path: '/api/apps/a/b/x' }, 'a/b'))).toBeNull();
  });
});

describe('findWindowSpec carries the stamp', () => {
  it('keeps open_in_new_window from the contributions payload', () => {
    const stamp = { path: '/api/apps/notes/panel' };
    const spec = findWindowSpec({ windows: [win(stamp)] }, 'notes.main');
    expect(spec.open_in_new_window).toEqual(stamp);
    expect(openInNewWindowUrl(spec)).toContain('/api/apps/notes/panel');
  });
});

describe('BasicWindow Open in new window button', () => {
  const mount = (windowSpec, extra = {}) => render(
    <BasicWindow title="Notes" spec={windowSpec.body.spec_data} windowSpec={windowSpec}
      windowKey="appwin:notes.main" onClose={extra.onClose || vi.fn()} onMaximize={vi.fn()} />,
  );

  it('shows for a default app with a valid stamp, before Maximize and Close', () => {
    mount(win({ path: '/api/apps/notes/panel' }));
    const titles = screen.getAllByRole('button').map((b) => b.getAttribute('title'));
    expect(titles).toEqual(['Open in new window', 'Maximize', 'Close']);
  });

  it.each([
    ['no stamp', undefined],
    ['opted out', false],
    ['another app path', { path: '/api/apps/other/p' }],
  ])('is absent for %s', (_n, stamp) => {
    mount(win(stamp));
    expect(screen.queryByTitle('Open in new window')).toBeNull();
    expect(screen.getAllByTitle('Maximize')).toHaveLength(1);
    expect(screen.getAllByTitle('Close')).toHaveLength(1);
  });

  it('opens the page with noopener and leaves the workspace window open', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const onClose = vi.fn();
    mount(win({ path: '/api/apps/notes/panel' }), { onClose });
    fireEvent.click(screen.getByTitle('Open in new window'));
    expect(open).toHaveBeenCalledTimes(1);
    const [url, target, features] = open.mock.calls[0];
    expect(new URL(url).pathname).toBe('/api/apps/notes/panel');
    expect(target).toBe('_blank');
    expect(features).toContain('noopener');
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('findAppDefaultWindow carries the stamp (Apps launcher path)', () => {
  it.each([
    [{ path: '/api/apps/notes/panel' }],
    [false],
  ])('keeps %j', (stamp) => {
    
    const spec = findAppDefaultWindow({ windows: [win(stamp)] }, 'notes');
    expect(spec.open_in_new_window).toEqual(stamp);
  });
});
