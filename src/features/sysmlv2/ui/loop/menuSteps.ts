/** The entries of an element's menu that lead through the requirement loop. */
import type { KernelElement } from '../../client/types';
import type { MenuAction } from '../ElementMenu';
import { REQUIREMENT_USAGE } from './loopModel';
import type { LoopStep } from './LoopDialog';

export function loopActions(element: KernelElement, ask: (next: LoopStep) => void): MenuAction[] {
    const disabled = element.name ? undefined : 'Give it a name first.';
    const entry = (label: string, testId: string, step: LoopStep['step']): MenuAction => ({ label, testId, disabled, run: () => ask({ step, element }) });
    if (REQUIREMENT_USAGE.test(element['@type']) && !element.role) {
        return [entry('Satisfied by…', 'v2-menu-satisfied-by', 'satisfy'), entry('Verify with…', 'v2-menu-verify-with', 'verify')];
    }
    if (element['@type'] === 'RequirementDefinition') return [entry('New requirement…', 'v2-menu-new-requirement', 'usage')];
    if (element['@type'] === 'VerificationCaseDefinition') return [entry('New verification case…', 'v2-menu-new-verification', 'usage')];
    return [];
}
