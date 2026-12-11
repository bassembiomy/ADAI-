import { it, expect } from 'vitest';
import { createSysmlGatewayState, executeSysmlCommand, computeImpactHash } from './sysmlCommandGateway';
import * as F from '../features/modelExplorer/adapters/modelExplorerFactories';
import * as drill from '../engine/sysml/diagramDrillDown';
it('deleting a value property removes its IBD presentation ids in the same undoable step', () => {
  const st: any = createSysmlGatewayState();
  const run = (c: any) => { const r = executeSysmlCommand(st, c); if (r.committed) Object.assign(st, r); return r; };
  for (const [k, id] of [['createValueType','Real'],['createBlock','Sys'],['createBlock','Motor']] as const) run({ type: 'createElement', element: (F as any)[k]({ id, name: id, ownerId: 'model' }) });
  const prop = (o: string, id: string, kind: string, t: string) => run({ type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: o, propertyKind: kind, typeId: t, name: id, featureId: id } });
  prop('Sys','motor','part','Motor'); prop('Motor','speed','value','Real'); prop('Sys','sysSpeed','value','Real');
  const plan: any = drill.planBlockIbd(st.repository, st.diagramPresentations ?? {}, 'Sys'); run(plan.command);
  const d = plan.diagramId;
  const dp = st.diagramPresentations[d];
  st.diagramPresentations[d] = { ...dp, elementIds: [...dp.elementIds, 'sysSpeed', 'motor/speed'], presentations: { ...dp.presentations, sysSpeed: { id: 'a', diagramId: d, semanticElementId: 'sysSpeed', bounds: {x:0,y:0} }, 'motor/speed': { id: 'b', diagramId: d, semanticElementId: 'motor/speed', bounds: {x:0,y:0} } } };
  for (const id of ['sysSpeed', 'speed']) {
    const r = run({ type: 'deleteElements', elementIds: [id] });
    if (!r.committed) run({ type: 'deleteElements', elementIds: [id], confirmedImpactHash: computeImpactHash(r.impact!) });
  }
  expect(st.diagramPresentations[d].elementIds).not.toContain('sysSpeed');
  expect(st.diagramPresentations[d].elementIds).not.toContain('motor/speed');
  expect(Object.keys(st.diagramPresentations[d].presentations)).not.toContain('motor/speed');
  run({ type: 'undo' }); run({ type: 'undo' });
  expect(st.diagramPresentations[d].elementIds).toContain('sysSpeed');
  expect(st.diagramPresentations[d].elementIds).toContain('motor/speed');
});
