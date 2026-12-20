import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/marketplaceApi', () => ({
  listSources: vi.fn(() => Promise.resolve({ sources: [] })),
  createSource: vi.fn(), updateSource: vi.fn(), deleteSource: vi.fn(),
  clearCredential: vi.fn(), testSource: vi.fn(),
  getAgentAccess: vi.fn(),
  setAgentAccess: vi.fn(),
}));
import { getAgentAccess, setAgentAccess } from '../api/marketplaceApi';
import MarketplaceTab from '../components/MarketplaceTab';

describe('MarketplaceTab agent access', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('shows the current mode and saves a change', async () => {
    getAgentAccess.mockResolvedValue({ mode: 'read' });
    setAgentAccess.mockResolvedValue({ mode: 'manage' });
    render(<MarketplaceTab />);
    const select = await screen.findByLabelText('Agent access');
    await waitFor(() => expect(select.value).toBe('read'));
    fireEvent.change(select, { target: { value: 'manage' } });
    await waitFor(() => expect(setAgentAccess).toHaveBeenCalledWith('manage'));
    await waitFor(() => expect(select.value).toBe('manage'));
  });

  it('reverts and shows the error when the save is refused', async () => {
    getAgentAccess.mockResolvedValue({ mode: 'read' });
    setAgentAccess.mockRejectedValue(new Error('jwt_required'));
    render(<MarketplaceTab />);
    const select = await screen.findByLabelText('Agent access');
    await waitFor(() => expect(select.value).toBe('read'));
    fireEvent.change(select, { target: { value: 'manage' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('jwt_required');
    expect(select.value).toBe('read');
  });
});
