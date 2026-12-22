/** Verification matrix, digital thread and configuration management panels. */
import type { ComponentType } from 'react';
import { CmPanel } from './CmPanel';
import { MatrixPanel } from './MatrixPanel';
import { ThreadPanel } from './ThreadPanel';
import type { PanelProps } from './types';

export type { PanelProps } from './types';

export const panels: Record<'matrix' | 'thread' | 'cm', ComponentType<PanelProps>> = { matrix: MatrixPanel, thread: ThreadPanel, cm: CmPanel };
