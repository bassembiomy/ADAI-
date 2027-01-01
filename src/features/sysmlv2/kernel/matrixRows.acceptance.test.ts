/** The rows of the verification matrix are requirements; concerns and viewpoints are answered by views, not verified. */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startKernel } from './kernelTestClient';

const text = `package M {
	part def Drone { attribute mass : ScalarValues::Real = 5.0; }
	part drone : Drone;
	requirement def Light { subject d : Drone; require constraint { d.mass <= 8.0 } }
	requirement <'R-1'> light : Light;
	satisfy light by drone;
	satisfy requirement alsoLight : Light by drone;
	concern def Cost { subject d : Drone; }
	concern lowCost : Cost;
	concern <'C-1'> audited { subject d : Drone; }
	requirement typedByConcern : Cost;
	viewpoint def CostView { frame concern c : Cost; }
	viewpoint costViewpoint : CostView { frame lowCost; }
	view overview { satisfy costViewpoint; satisfy requirement authority : CostView; }
	verification def Audit { subject d : Drone; objective { verify audited; } }
}`;
let kernel: Awaited<ReturnType<typeof startKernel>>;
beforeAll(async () => { kernel = await startKernel(); }, 90_000);
afterAll(() => kernel?.stop());

test('concerns and viewpoints are no rows, unless a verification case verifies one', async () => {
    const files = [{ path: 'm.sysml', text }];
    const { diagnostics } = (await kernel.call('POST', '/adia/v1/analyze', { files })).body as any;
    expect(diagnostics.filter((item: any) => item.severity === 'error')).toEqual([]);
    const { rows } = (await kernel.call('POST', '/adia/v1/matrix', { files })).body as any;
    expect(rows.map((row: any) => row.name).sort()).toEqual(['alsoLight', 'audited', 'light']);
});
