/** Switch for outside tools' access to the OMG API, for the Configuration panel. Off until the user turns it on. */
import React, { useEffect, useState } from 'react';
import { kernelClient, type KernelClient } from './kernelClient';
import type { ExternalAccess, ExternalAccessOptions } from './types';

export interface ExternalAccessCardProps {
  client?: Pick<KernelClient, 'externalAccess' | 'setExternalAccess'>;
  /** The open repository project, to show its address. */
  projectId?: string;
}

export function ExternalAccessCard({ client = kernelClient(), projectId }: ExternalAccessCardProps) {
  const [access, setAccess] = useState<ExternalAccess | null>(null);
  const [token, setToken] = useState('');
  const [readOnly, setReadOnly] = useState(true);
  const [port, setPort] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    client.externalAccess().then(
      value => { if (current) { setAccess(value); setReadOnly(value.readOnly); } },
      failure => { if (current) setError((failure as Error).message); },
    );
    return () => { current = false; };
  }, [client]);

  const apply = async (options: ExternalAccessOptions) => {
    setBusy(true);
    setError('');
    try {
      const value = await client.setExternalAccess(options);
      setAccess(value);
      setReadOnly(value.readOnly);
      // A token already on screen stays until access is switched off or the token is replaced.
      setToken(previous => (value.enabled ? value.token ?? previous : ''));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const wantedPort = port.trim() === '' ? 0 : Number(port);
  const portValid = Number.isInteger(wantedPort) && wantedPort >= 0 && wantedPort <= 65535;
  const address = access?.enabled ? `http://127.0.0.1:${access.port}/projects${projectId ? `/${projectId}` : ''}` : '';
  const copy = (text: string) => { void navigator.clipboard?.writeText(text); };
  const button = (label: string, testId: string, onClick: () => void, disabled = false) => (
    <button type="button" className="ui-control v2-button" data-help-topic="sysml-v2" data-testid={testId} disabled={busy || disabled} onClick={onClick}>
      {label}
    </button>
  );

  return (
    <section data-testid="v2-external-access" aria-label="External API access">
      <h4>External access to the API</h4>
      <p className="v2-muted">
        Lets programs on this computer use the OMG API of the digital thread with their own token. Anyone who has the token can
        read every repository project of this user. It switches off when ADIA closes.
      </p>
      {error && <div className="v2-message" role="alert">{error}</div>}
      {access && (
        <>
          <p role="status" data-testid="v2-external-status">
            {access.enabled ? `On, port ${access.port}, ${access.readOnly ? 'read-only' : 'read and write'}` : 'Off'}
          </p>
          <div className="v2-inline">
            <label>
              <input type="checkbox" data-help-topic="sysml-v2" data-testid="v2-external-readonly" checked={readOnly} disabled={busy}
                onChange={event => {
                  setReadOnly(event.target.checked);
                  if (access.enabled) void apply({ enabled: true, readOnly: event.target.checked });
                }} />
              {' '}Read-only
            </label>
            <label>
              Port{' '}
              <input data-help-topic="sysml-v2" data-testid="v2-external-port" inputMode="numeric" placeholder="automatic" value={port}
                onChange={event => setPort(event.target.value)} />
            </label>
            {access.enabled ? (
              <>
                {button('New token', 'v2-external-rotate', () => { void apply({ enabled: true, readOnly, rotate: true }); })}
                {button('Change port', 'v2-external-change', () => { void apply({ enabled: true, readOnly, port: wantedPort }); }, !portValid || wantedPort === 0)}
                {button('Switch off', 'v2-external-disable', () => { void apply({ enabled: false }); })}
              </>
            ) : button('Switch on', 'v2-external-enable', () => { void apply({ enabled: true, readOnly, port: wantedPort }); }, !portValid)}
          </div>
          {access.enabled && (
            <div className="v2-inline">
              <code data-testid="v2-external-address">{address}</code>
              {button('Copy address', 'v2-external-copy-address', () => copy(address))}
            </div>
          )}
          {access.enabled && (token ? (
            <div className="v2-inline">
              <code data-testid="v2-external-token">{token}</code>
              {button('Copy token', 'v2-external-copy-token', () => copy(token))}
              <span className="v2-muted">Shown only now.</span>
            </div>
          ) : <p className="v2-muted">The token was shown when it was made. Use New token to get another.</p>)}
        </>
      )}
    </section>
  );
}
