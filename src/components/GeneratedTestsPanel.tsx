/** What Run tests of the code dialog found: the real result of the compiled unit tests. */
import React from 'react';
import type { GeneratedTestsReply } from '../services/generatedTestsClient';

const seconds = (ms?: number) => `${((ms ?? 0) / 1000).toFixed(1)} s`;

export const GeneratedTestsPanel: React.FC<{ running: boolean; reply: GeneratedTestsReply | null }> = ({ running, reply }) => {
  if (!running && !reply) return null;
  const state = running ? 'running' : !reply!.ok ? 'stopped' : reply!.failed === 0 ? 'passed' : 'failed';
  const look = {
    running: 'border-[var(--border-default)] text-[var(--text-secondary)]',
    passed: 'border-emerald-600/50 text-emerald-500',
    failed: 'border-red-600/50 text-red-500',
    stopped: 'border-amber-600/50 text-amber-500',
  }[state];
  const title = {
    running: 'Compiling and running the unit tests...',
    passed: `All ${reply?.passed} unit tests passed`,
    failed: `${reply?.failed} of ${reply?.planned} unit tests failed`,
    stopped: reply?.code === 'CANCELLED' ? 'Test run cancelled' : 'The unit tests did not run to the end',
  }[state];
  return (
    <div role="status" data-testid="generated-tests-result" data-state={state} className={`border rounded-lg p-4 mb-5 select-text ${look}`}>
      <h3 className="text-sm font-semibold">{title}</h3>
      {!running && (
        <div className="mt-1.5 text-xs text-[var(--text-secondary)] space-y-1.5">
          {!reply!.ok && reply!.code !== 'CANCELLED' && <p>{reply!.message}</p>}
          {reply!.compiler && <p>{reply!.compiler}; compiled in {seconds(reply!.compileMs)}{reply!.runMs !== undefined && `, ran in ${seconds(reply!.runMs)}`}</p>}
          {reply!.ok && <p>The C code was compared with the simulation on this computer. This says nothing about timing or drivers on the MCU.</p>}
          {!!reply!.failures?.length && (
            <ul className="max-h-40 overflow-y-auto space-y-1 font-mono text-[11px]">
              {reply!.failures.map((failure) => <li key={failure.id}><span className="text-red-500">{failure.id}</span> {failure.message}</li>)}
            </ul>
          )}
          {reply!.output && <pre className="max-h-40 overflow-auto font-mono text-[11px] whitespace-pre-wrap">{reply!.output}</pre>}
        </div>
      )}
    </div>
  );
};
