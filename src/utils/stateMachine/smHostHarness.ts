import { realScale } from './smFixedPoint';
import type { SemanticModel } from './smSemanticModel';
import { elementCount, elementSuffix } from './smArrays';
import { cVariableRef } from './smData';

export const renderHostSmokeHarness = (ir: SemanticModel, vectorCount = 1): string => {
  const c90 = ir.verification.cStandard === 'c90';
  const stateKeys = Object.keys(ir.states);
  const firstEnum = stateKeys.length > 0 ? ir.states[stateKeys[0]].enumName : 'SM_ST_IDLE';

  const vars = Object.values(ir.variables);
  const varFormatStr = vars
    .map((v) => (v.dimensions === undefined
      ? `"${v.name}":${v.type === 'bool' ? '%s' : '%.6g'}`
      : `"${v.name}":[${new Array<string>(elementCount(v.dimensions)).fill('%.6g').join(',')}]`))
    .join(',');
  const varArgsStr = vars.length > 0
    ? ', ' + vars.flatMap((v) => {
        const reference = cVariableRef(v, 'instance.');
        if (v.dimensions !== undefined) {
          return Array.from({ length: elementCount(v.dimensions) }, (_, at) => `(double)(${reference}${elementSuffix(v.dimensions!, at)})${realScale(v)}`);
        }
        return [v.type === 'bool' ? `(${reference} ? "true" : "false")` : `(double)(${reference})${realScale(v)}`];
      }).join(', ')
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


