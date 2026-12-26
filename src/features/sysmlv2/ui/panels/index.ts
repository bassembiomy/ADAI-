/** Problems, parameters, verification matrix, digital thread and configuration management panels. */
import type { ComponentType } from 'react';
import { ParametersPanel } from '../../design/ParametersPanel';
import { LibrariesPanel } from '../../libraries/LibrariesPanel';
import { CmPanel } from './CmPanel';
import { MatrixPanel } from './MatrixPanel';
import { ProblemsPanel } from './ProblemsPanel';
import { ThreadPanel } from './ThreadPanel';
import type { PanelProps } from './types';

export type { PanelProps } from './types';

export const panels: Record<'problems' | 'parameters' | 'libraries' | 'matrix' | 'thread' | 'cm', ComponentType<PanelProps>> = { problems: ProblemsPanel, parameters: ParametersPanel, libraries: LibrariesPanel, matrix: MatrixPanel, thread: ThreadPanel, cm: CmPanel };
