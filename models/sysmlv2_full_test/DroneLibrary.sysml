library package <DL> DroneLibrary {
	doc /* Reusable definitions of the delivery drone: quantities, modes, signals, ports and marks. */
	private import ScalarValues::*;
	public import ISQ::*;
	public import SI::*;

	enum def FlightMode {
		enum grounded;
		enum hover;
		enum mission;
		enum returnHome;
	}
	enum def Severity :> Integer {
		enum minor = 1;
		enum major = 2;
		enum critical = 3;
	}
	attribute def GeoPoint {
		attribute latitude : Real;
		attribute longitude : Real;
		attribute altitude : LengthValue;
	}

	item def Energy;
	item def Command {
		attribute mode : FlightMode;
	}
	item def TakeOff :> Command;
	item def Land :> Command;
	item def Abort :> Command;
	item def Telemetry {
		attribute charge : Real;
		attribute position : GeoPoint;
	}
	item def Parcel {
		attribute mass : MassValue;
	}

	port def PowerPort {
		out item energy : Energy;
		attribute voltage : ElectricPotentialValue;
	}
	port def CommandPort {
		in item command : Command;
		out item telemetry : Telemetry;
	}

	connection def Mount {
		end part carrier;
		end part unit;
	}
	interface def PowerLink {
		end port source : PowerPort;
		end port sink : ~PowerPort;
	}
	allocation def Realize {
		end occurrence logical;
		end occurrence physical;
	}
	flow def EnergyFlow;

	metadata def SafetyRelevant {
		attribute severity : Severity;
		attribute rationale : String;
	}
	metadata def Reviewed;
}
