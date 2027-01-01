/** The verification matrix of the model as it is now, judged. Used by the matrix panel and the report. */
import { useEffect, useState } from 'react';
import type { KernelFile, MatrixResult } from '../../client/types';
import { isSignedBy, latestRecord, verificationSignature } from '../../verification/evidence';
import { judgeMatrix } from '../../verification/judgement';
import { useModelState } from '../../design/useModelState';
import type { SysmlV2HostProps } from '../../project/host';
import type { ModelStore } from '../store';

export function useJudgement(host: SysmlV2HostProps, store: ModelStore) {
    const { files, link } = useModelState(store);
    /** The matrix without run results, and the files it answers. */
    const [baseline, setBaseline] = useState<{ files: KernelFile[]; result: MatrixResult | null; failed: string } | null>(null);

    // With linked designs the store keeps the matrix: only it knows what was read of them.
    const linked = files.some(file => file.text.includes('DesignSource'));
    const design = link.files === files ? link.values : undefined;

    useEffect(() => {
        if (linked) return;
        let stale = false;
        store.client.matrix(files).then(result => { if (!stale) setBaseline({ files, result, failed: '' }); }).catch(error => {
            if (stale) return;
            setBaseline({ files, result: null, failed: `The kernel did not answer: ${(error as Error).message}` });
            store.report(error);
        });
        return () => { stale = true; };
    }, [files, linked, store]);

    const record = latestRecord(host.project);
    const signature = verificationSignature(files, host.runtime, host.project.stateMachines, design);
    const stale = !!record && !isSignedBy(record, signature, files, host.runtime, host.project.stateMachines, design);
    const current = record && !stale && record.matrix ? record.matrix : null;
    const matrix = linked ? link.matrix : baseline?.result ?? null;
    // Verdicts of an older text or of older design values must not look current.
    const pending = !current && (linked ? !link.fresh || link.files !== files : baseline?.files !== files);
    const failed = current ? '' : linked ? link.failed : baseline?.files === files ? baseline.failed : '';

    return { ...judgeMatrix({ matrix, record, stale, pending, failed, link }), signature, design, link };
}
