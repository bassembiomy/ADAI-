// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExternalAccessCard } from './ExternalAccessCard';
import type { ExternalAccess, ExternalAccessOptions } from './types';

afterEach(cleanup);

const fake = () => {
  let state: ExternalAccess = { enabled: false, port: null, readOnly: true };
  let made = 0;
  const setExternalAccess = vi.fn(async (options: ExternalAccessOptions): Promise<ExternalAccess> => {
    const fresh = options.enabled && (!state.enabled || options.rotate);
    state = options.enabled
      ? { enabled: true, port: options.port || state.port || 5000, readOnly: options.readOnly ?? true }
      : { enabled: false, port: null, readOnly: true };
    return fresh ? { ...state, token: `token-${++made}` } : state;
  });
  return { externalAccess: async () => state, setExternalAccess };
};

describe('ExternalAccessCard', () => {
  it('starts off, shows the token once on switching on and forgets it on switching off', async () => {
    const client = fake();
    render(<ExternalAccessCard client={client} projectId="p1" />);
    expect((await screen.findByTestId('v2-external-status')).textContent).toBe('Off');
    expect(screen.queryByTestId('v2-external-token')).toBeNull();

    fireEvent.click(screen.getByTestId('v2-external-enable'));
    expect((await screen.findByTestId('v2-external-token')).textContent).toBe('token-1');
    expect(client.setExternalAccess).toHaveBeenLastCalledWith({ enabled: true, readOnly: true, port: 0 });
    expect(screen.getByTestId('v2-external-address').textContent).toBe('http://127.0.0.1:5000/projects/p1');

    fireEvent.click(screen.getByTestId('v2-external-readonly'));
    await screen.findByText(/read and write/);
    expect(screen.getByTestId('v2-external-token').textContent).toBe('token-1');

    fireEvent.click(screen.getByTestId('v2-external-disable'));
    await screen.findByText('Off');
    expect(screen.queryByTestId('v2-external-token')).toBeNull();
  });

  it('shows a failure and does not claim to be on', async () => {
    const client = fake();
    client.setExternalAccess.mockRejectedValueOnce(new Error('Port 80 cannot be opened'));
    render(<ExternalAccessCard client={client} />);
    fireEvent.click(await screen.findByTestId('v2-external-enable'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Port 80/);
    expect(screen.getByTestId('v2-external-status').textContent).toBe('Off');
  });
});
