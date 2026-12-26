/** The store's state, for parts that are given the store and no host. */
import { useSyncExternalStore } from 'react';
import type { ModelStore } from '../ui/store';

export const useModelState = (store: ModelStore) => useSyncExternalStore(store.subscribe, store.getState, store.getState);
