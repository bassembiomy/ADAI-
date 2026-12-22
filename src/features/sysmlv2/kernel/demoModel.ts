/** Planner-owned fixture: one small vehicle model that touches every SysML v2 area ADIA supports. */
export const demoText = `package Demo {
	private import ScalarValues::*;
	private import SI::*;
	private import AnalysisTooling::*;
	private import ADIA::*;
	private import Views::*;

	// a line comment that must survive every edit
	port def PowerPort { out item power : PowerItem; }
	item def PowerItem;
	attribute def Mode;
	enum def Colour { enum red; enum green; }
	part def Battery { port out1 : PowerPort; attribute capacity : Real = 60.0; }
	part def Motor { port in1 : ~PowerPort; attribute eff : Real = 0.9; }
	part def Vehicle {
		attribute mass : Real;
		attribute doubled : Real = mass * 2;
		attribute len :> ISQ::length = 2500 [mm];
		part battery : Battery;
		part motor[1..4] : Motor;
		connection link connect battery.out1 to motor.in1;
		flow battery.out1.power to motor.in1.power;
		assert constraint massOk { mass <= 2000.0 }
	}
	part car : Vehicle { :>> mass = 1500.0; }
	part truck : Vehicle { :>> mass = 2500.0; }

	requirement def <'R-1'> MassReq {
		doc /* The vehicle shall weigh no more than the limit. */
		subject v : Vehicle;
		attribute lim : Real;
		assume constraint { v.mass > 0.0 }
		require constraint { v.mass <= lim }
	}
	requirement <'R-1.1'> massReq : MassReq { doc /* The car shall weigh no more than 2000 kg. */ subject v = car; :>> lim = 2000.0; }
	requirement <'R-1.2'> truckReq : MassReq { doc /* The truck shall weigh no more than 2000 kg. */ subject v = truck; :>> lim = 2000.0; }
	requirement <'R-2'> speedReq {
		doc /* The motor speed shall not exceed 100 rad/s. */
		subject v : Vehicle;
		attribute speed : Real;
		require constraint { speed <= 100.0 }
	}
	satisfy massReq by car;
	satisfy truckReq by truck;

	action def Drive {
		in item p : PowerItem; out item q : PowerItem;
		first start;
		then fork f1;
		action accelerate; action steer;
		first f1 then accelerate; first f1 then steer;
		join j1; first accelerate then j1; first steer then j1;
		first j1 then done;
	}
	state def Controller {
		entry; then off;
		state off;
		state on { do action run; }
		transition t1 first off accept Mode if true then on;
	}
	allocation def Alloc { end l; end r; }
	allocate Drive to Vehicle;
	use case def Travel { subject v : Vehicle; actor driver; objective { doc /* arrive */ } }
	calc def KE { in m : Real; in v : Real; return : Real = 0.5 * m * v ** 2; }
	analysis def MassAnalysis { subject v : Vehicle; objective o; return total : Real = v.mass; }
	verification def MassTest {
		subject v : Vehicle;
		objective { verify massReq; verify truckReq; }
	}
	verification def SpeedTest {
		subject v : Vehicle;
		metadata ToolExecution { toolName = "X-Bridges"; uri = "adia://xbridges/main"; }
		attribute measured : Real { @ToolVariable { name = "Scope1.in1"; } @Measure { kind = MeasureKind::max; } }
		objective { verify speedReq { :>> speed = measured; } }
	}
	concern def Safety { stakeholder s; }
	viewpoint def SafetyView { frame concern c : Safety; }
	view structure : StandardViewDefinitions::GeneralView { expose Demo::**; render asTreeDiagram; }
	dependency from Vehicle to Battery;
}
`;
export const demoFiles = [{ path: 'demo.sysml', text: demoText }];
