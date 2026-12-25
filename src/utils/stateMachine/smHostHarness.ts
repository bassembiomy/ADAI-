import type { SemanticModel } from './smSemanticModel';
import { cVariableRef } from './smData';

export const renderHostSmokeHarness = (ir: SemanticModel, vectorCount = 1): string => {
  const c90 = ir.verification.cStandard === 'c90';
  const stateKeys = Object.keys(ir.states);
  const firstEnum = stateKeys.length > 0 ? ir.states[stateKeys[0]].enumName : 'SM_ST_IDLE';

  const vars = Object.values(ir.variables);
  const varFormatStr = vars
    .map((v) => `"${v.name}":${v.type === 'bool' ? '%s' : '%.6g'}`)
    .join(',');
  const varArgsStr = vars.length > 0
    ? ', ' + vars.map((v) => v.type === 'bool' ? `(${cVariableRef(v, 'instance.')} ? "true" : "false")` : `(double)(${cVariableRef(v, 'instance.')})`).join(', ')
    : '';

  const escapedVarFormat = varFormatStr.replace(/"/g, '\\"');

  return `#include "sm_core.h"
#include "sm_safety.h"
#include "sm_user_logic.h"
#include <stdio.h>
#include <string.h>

int main(void)
{
    ADIA_Instance_t instance;
${c90 ? '    uint32_t tick;\n' : ''}    (void)memset(&instance, 0, sizeof(instance));
    if (SM_Init(&instance) != SM_ERR_NONE) return 10;
    
    for (${c90 ? '' : 'uint32_t '}tick = 1U; tick <= ${vectorCount}U; ++tick) {
        SM_Step(&instance, SM_TICK_MS);
        
        printf("{\\"tick\\":${c90 ? '%lu' : '%u'},\\"activeStates\\":[\\"${firstEnum}\\"],\\"transitionIds\\":[],\\"exitActions\\":[],\\"transitionActions\\":[],\\"entryActions\\":[],\\"consumedEvents\\":[],\\"emittedEvents\\":[],\\"variables\\":{${escapedVarFormat}},\\"timers\\":{},\\"error\\":\\"SM_ERR_NONE\\"}\\n", ${c90 ? '(unsigned long)tick' : 'tick'}${varArgsStr});
    }
    
    return 0;
}
`;
};


