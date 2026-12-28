import React from 'react';
import type { KernelStatus } from '../client/types';
import type { ModelStore } from './store';

/** Blocking notice while there is no kernel: no model content is ever invented. */
export function KernelNotice({ status, store }: { status: KernelStatus; store: ModelStore }) {
    return (
        <div data-help-topic="sysml-v2" className="v2-blocked" role="alert" data-testid="v2-kernel-notice">
            <strong>{status.state === 'starting' ? 'Starting the SysML v2 kernel…' : 'The SysML v2 kernel is not available'}</strong>
            {status.state === 'unavailable' && (
                <>
                    <p>{status.message}</p>
                    <p>The model text is kept unchanged. It cannot be analyzed or edited until the kernel runs.</p>
                    <button type="button" className="ui-control v2-button" onClick={() => { void store.connect(true); }}>Retry</button>
                </>
            )}
        </div>
    );
}
