/** A value of several parts (ends, trigger, step, payload) is put together here and sent only when it is complete. */
import { useEffect, useRef, useState } from 'react';
import type { Ref } from '../../client/types';

/** A reference as `set` takes it: by the name that is written. */
export const refValue = (ref: Ref) => ({ name: ref.name, ...(ref.conjugated ? { conjugated: true } : {}) });
/** Without the parts that are not stated. */
export const statedParts = <T extends object>(value: T) =>
    Object.fromEntries(Object.entries(value).filter(([, part]) => part !== undefined && part !== '' && part !== null)) as T;

/** The parts being entered; they follow the model when it changes. */
export function useParts<T>(value: T) {
    const [draft, setDraft] = useState(value);
    const latest = useRef(draft);
    const key = JSON.stringify(value) ?? '';
    useEffect(() => { latest.current = value; setDraft(value); }, [key]);
    const update = (next: T) => { latest.current = next; setDraft(next); };
    /** `latest` is what was entered last, also between two renders. */
    return { draft, latest, update };
}
