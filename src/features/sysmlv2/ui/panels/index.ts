/** Problems, parameters, verification matrix, digital thread and configuration management panels. */
import type { ComponentType } from 'react';
import { ParametersPanel } from '../../design/ParametersPanel';
import { CmPanel } from './CmPanel';
import { MatrixPanel } from './MatrixPanel';
import { ProblemsPanel } from './ProblemsPanel';
import { ThreadPanel } from './ThreadPanel';
import type { PanelProps } from './types';

export type { PanelProps } from './types';

export const panels: Record<'problems' | 'parameters' | 'matrix' | 'thread' | 'cm', ComponentType<PanelProps>> = { problems: ProblemsPanel, parameters: ParametersPanel, matrix: MatrixPanel, thread: ThreadPanel, cm: CmPanel };
