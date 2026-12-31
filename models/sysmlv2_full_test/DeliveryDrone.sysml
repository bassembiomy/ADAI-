package <DD> DeliveryDrone {
	doc /* Full SysML v2 test model of ADIA. One delivery drone that uses every element kind of the language. */
	comment about Structure, Requirements /* Structure and requirements are linked by satisfy and verify. */
	public import DroneLibrary::*;
	private import ScalarValues::*;

	package Requirements {
		doc /* What the drone shall do, and the concerns behind it. */

		concern def SafeOperation {
			doc /* People below the flight path shall not be hurt. */
			stakeholder authority;
		}
		concern lowCost {
			doc /* The operator wants a low cost per delivery. */
			stakeholder operator;
		}

		requirement def <'RD-1'> MassLimit {
			doc /* The total mass shall not exceed the limit. */
			subject drone : Structure::Drone;
			attribute limit : MassValue;
			assume constraint loaded { drone.payload <= 2.5 [kg] }
			require constraint massBelowLimit { drone.totalMass <= limit }
		}

		requirement <'R-0'> droneNeeds {
			doc /* The delivery drone shall be safe, light and long flying. */
			subject drone : Structure::Drone = Structure::drone;
			stakeholder authority;
			actor pilot : Context::Pilot;
			frame concern safe : SafeOperation;
			frame lowCost;

			requirement <'R-1'> takeOffMass : MassLimit {
				doc /* The take-off mass shall not exceed 8 kg. */
				subject drone = Structure::drone;
				attribute redefines limit = 8.0 [kg];
				metadata RiskMetadata::Risk { totalRisk = RiskMetadata::RiskLevelEnum::high; }
			}
			requirement <'R-2'> endurance {
				doc /* The drone shall fly at least 20 min with a full battery. */
				subject drone : Structure::Drone = Structure::drone;
				attribute required : DurationValue = 20.0 [min];
				require constraint longEnough { drone.flightTime >= required }
			}
			requirement <'R-3'> noise {
				doc /* The sound level at 10 m shall not exceed 60 dB. Fails on purpose: the drone reaches 64. */
				subject drone : Structure::Drone = Structure::drone;
				attribute maximum : Real = 60.0;
				require constraint quiet { drone.soundLevel <= maximum }
			}
			requirement <'R-4'> controllerReady {
				doc /* The flight controller shall report that it is ready. Decided by the state machine tool. */
				attribute ready : Boolean;
				require constraint isReady { ready }
			}
			requirement <'R-5'> thrustMargin {
				doc /* The simulated thrust shall be at least 1.5 times the weight. Decided by X-Bridges. */
				attribute ratio : Real;
				require constraint enough { ratio >= 1.5 }
			}
			requirement <'R-7'> supplyVoltage {
				doc /* The simulated supply shall give at least 22 V. Decided by V-Lab. */
				attribute voltage : Real;
				require constraint highEnough { voltage >= 22.0 }
			}
			requirement <'R-6'> startMode {
				doc /* The drone shall start on the ground. */
				subject drone : Structure::Drone = Structure::drone;
				require constraint onGround { drone.mode == FlightMode::grounded }
			}
		}
	}

	package Context {
		doc /* Who and what is around the drone. */
		part def Pilot {
			port remote : ~CommandPort;
		}
		part def Customer;
		part def DeliveryContext {
			part pilot : Pilot;
			part customer : Customer;
			part drone : Structure::Drone;
			ref item parcel : Parcel;
			connection radio connect pilot.remote to drone.radio;
			message order of TakeOff from pilot to drone;
			message report of Telemetry from drone to pilot;
			message delivered from drone to customer;
		}
		individual part def DroneSerial001 :> Structure::Drone;
		individual occurrence def FirstDeliveryDay;
		occurrence def Delivery {
			event occurrence orderReceived;
			event occurrence parcelHandedOver;
			first orderReceived then parcelHandedOver;
		}
		occurrence firstDelivery : Delivery {
			timeslice occurrence flying;
			snapshot occurrence landed;
		}
	}

	package Structure {
		doc /* The parts of the drone and how they are connected. */

		abstract part def Component {
			attribute mass : MassValue;
		}
		part def Arm;
		part def Frame :> Component {
			attribute redefines mass = 1.4 [kg];
			part arm : Arm [4];
		}
		part def Battery :> Component {
			attribute redefines mass default = 2.0 [kg];
			attribute capacity : EnergyValue = 1800000.0 [J];
			attribute charge : Real := 100.0;
			port output : PowerPort;
			out item stored : Energy;
		}
		part def Motor :> Component {
			attribute redefines mass = 0.2 [kg];
			attribute thrust : ForceValue = 35.0 [N];
			port supply : ~PowerPort;
			in item used : Energy;
		}
		#SafetyRelevant part def FlightController :> Component {
			attribute redefines mass = 0.1 [kg];
			attribute boardVoltage : ElectricPotentialValue = 5.0 [V];
			port supply : ~PowerPort;
			port link : CommandPort;
			exhibit state flight : Behavior::FlightStates;
			perform action supervise : Behavior::Supervise;
		}

		variation part def CameraChoice :> Component {
			variant part daylight : Camera;
			variant part thermal : Camera;
		}
		part def Camera :> Component {
			attribute redefines mass = 0.3 [kg];
		}

		part def Drone :> Component {
			metadata SafetyRelevant {
				severity = Severity::critical;
				rationale = "It flies above people.";
			}
			attribute payload : MassValue := 2.0 [kg];
			attribute mode : FlightMode := FlightMode::grounded;
			attribute soundLevel : Real = 64.0;
			constant attribute cruisePower : PowerValue = 1000.0 [W];
			derived attribute totalMass : MassValue = airframe.mass + battery.mass + 4 * motor.mass + controller.mass + camera.mass + payload;
			derived attribute flightTime : DurationValue = battery.capacity / cruisePower;
			attribute busVoltage : ElectricPotentialValue;

			part airframe : Frame;
			part battery : Battery;
			part motor : Motor;
			part controller : FlightController;
			part camera : Camera;
			port radio : CommandPort;
			ref part base : Component [0..1];
			ref owner;

			connection batteryMount : Mount connect airframe to battery;
			connect airframe to controller;
			interface motorPower : PowerLink connect battery.output to motor.supply;
			interface boardPower : PowerLink connect battery.output to controller.supply;
			binding sameVoltage bind busVoltage = battery.output.voltage;
			flow driveEnergy : EnergyFlow of Energy from battery.stored to motor.used;
			assert constraint chargeInRange { battery.charge >= 0.0 and battery.charge <= 100.0 }
		}
		part drone : Drone;
		alias Uav for Drone;
	}

	package Behavior {
		doc /* What the drone does, as actions and states. */

		attribute def Tick;
		action def TakePicture {
			out item picture;
		}
		action def Navigate {
			in target : GeoPoint;
			out reached : Boolean;
		}
		action def Deliver {
			in item parcel : Parcel;
			out item proof;
			action climb;
			action cruise : Navigate;
			action film : TakePicture;
			action descend;
			action backHome;
			action store {
				in item picture;
			}
			fork split;
			join meet;
			decide reachable;
			merge finish;

			first start then climb;
			succession climbed first climb then reachable;
			succession go first reachable if true then split;
			first reachable if false then backHome;
			first split then cruise;
			first split then film;
			first cruise then meet;
			first film then store;
			first store then meet;
			first meet then descend;
			first descend then finish;
			first backHome then finish;
			first finish then done;
			succession flow keepPicture from film.picture to store.picture;
			bind proof = film.picture;
		}
		action def Choose {
			attribute level : Real;
			action measure;
			then decide check;
				if level > 20.0 then fly;
				else charge;
			action fly;
			action charge;
		}
		action def Supervise {
			attribute count : Integer := 0;
			attribute charge : Real := 100.0;
			port link : CommandPort;
			action wait accept order : TakeOff via link;
			then action pause accept after 5 [s];
			then action raise assign count := count + 1;
			then action warn if charge < 20.0 {
				action alarm;
			} else {
				action proceed;
			}
			then action drain while charge > 30.0 {
				assign charge := charge - 10.0;
			} until count > 9;
			then action each for index in 1..4 {
				action checkMotor;
			}
			then action report send Telemetry() via link;
			then action stop terminate;
		}

		state def FlightStates {
			attribute altitude : Real;
			port link : CommandPort;
			entry action selfTest;
			do action monitor;
			exit action powerDown;
			state grounded;
			state flying parallel {
				state navigation;
				state recording;
			}
			state emergency {
				entry action alarm;
				exit;
			}
			transition starting first start then grounded;
			transition takeOff first grounded accept TakeOff via link if altitude < 1.0 do action spinUp then flying;
			transition land first flying accept Land via link then grounded;
			transition abort first flying accept Abort via link do send Telemetry() via link then emergency;
			transition recovered first emergency accept after 10 [s] then grounded;
		}
		state patrol : FlightStates;
	}

	package UseCases {
		doc /* What the users want from the drone. */
		use case def DeliverParcel {
			subject drone : Structure::Drone;
			actor pilot : Context::Pilot;
			actor customer : Context::Customer;
			objective {
				doc /* The parcel is at the customer and the drone is back. */
			}
			include use case preflight : CheckDrone;
			include use case monitorFlight [0..1] : MonitorFlight;
		}
		use case def CheckDrone {
			subject drone : Structure::Drone;
			actor technician;
		}
		use case def MonitorFlight {
			subject drone : Structure::Drone;
		}
		use case deliverToday : DeliverParcel;
		case def Incident {
			subject drone : Structure::Drone;
			objective {
				doc /* Find the cause. */
			}
		}
		case lostLink : Incident;
	}

	package Allocations {
		doc /* Functions on parts. */
		allocation def FunctionToPart :> Realize;
		action deliver : Behavior::Deliver;
		allocation flying : FunctionToPart allocate deliver to Structure::drone;
		allocate deliver.film to Structure::drone.camera;
		dependency why from Structure to Requirements;
	}

	package Analysis {
		doc /* Calculations, constraints and analysis cases. */
		calc def FlightTime {
			in energy : EnergyValue;
			in power : PowerValue;
			return time : DurationValue = energy / power;
		}
		calc hoverTime : FlightTime {
			in energy = Structure::drone.battery.capacity;
			in power = Structure::drone.cruisePower;
		}
		constraint def Within {
			in actual : Real;
			in maximum : Real;
			actual <= maximum
		}
		constraint chargeOk : Within {
			in actual = Structure::drone.battery.charge;
			in maximum = 100.0;
		}
		analysis def EnduranceStudy {
			subject drone : Structure::Drone;
			objective {
				doc /* Find how long the drone flies. */
			}
			return time : DurationValue = drone.battery.capacity / drone.cruisePower;
		}
		analysis endurance : EnduranceStudy {
			subject drone = Structure::drone;
		}
	}

	package Verification {
		doc /* How each requirement is checked, and what satisfies it. */
		verification def InspectMass {
			subject drone : Structure::Drone;
			objective {
				verify Requirements::droneNeeds.takeOffMass;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::inspect; }
			return verdict = VerificationCases::VerdictKind::pass;
		}
		verification inspectMass : InspectMass {
			subject drone = Structure::drone;
		}
		verification enduranceTest {
			subject drone = Structure::drone;
			objective {
				verify Requirements::droneNeeds.endurance;
			}
		}
		verification noiseTest {
			subject drone = Structure::drone;
			objective {
				verify Requirements::droneNeeds.noise;
			}
		}
		verification startModeTest {
			subject drone = Structure::drone;
			objective {
				verify Requirements::droneNeeds.startMode;
			}
		}
		satisfy Requirements::droneNeeds by Structure::drone;
		satisfy Requirements::droneNeeds.takeOffMass by Structure::drone;
		satisfy Requirements::droneNeeds.endurance by Structure::drone;
		not satisfy Requirements::droneNeeds.noise by Structure::drone;
	}

	package Viewpoints {
		doc /* Who reads what. */
		private import Views::*;
		viewpoint def SafetyViewpoint {
			doc /* What the authority needs to see. */
			frame concern safe : Requirements::SafeOperation;
			stakeholder authority;
		}
		viewpoint costViewpoint {
			frame Requirements::lowCost;
		}
		rendering def DroneTable;
		rendering droneTable : DroneTable;
		view def StructureView {
			satisfy requirement authorityView : SafetyViewpoint;
			filter @SysML::PartUsage;
			render rendering picture : DroneTable;
		}
		view structureView : StructureView {
			expose Structure::*;
			expose Structure::drone::**;
		}
		view requirementsView {
			doc /* The requirements of the drone. */
			expose Requirements::**;
			render Views::asElementTable;
		}
		view droneInside : StandardViewDefinitions::InterconnectionView {
			expose Structure::Drone;
		}
		view deliverFlow : StandardViewDefinitions::ActionFlowView {
			expose Behavior::Deliver;
		}
		view superviseFlow : StandardViewDefinitions::ActionFlowView {
			expose Behavior::Supervise;
		}
		view flightStates : StandardViewDefinitions::StateTransitionView {
			expose Behavior::FlightStates;
		}
		view radioTalk : StandardViewDefinitions::SequenceView {
			expose Context::DeliveryContext;
		}
		view useCaseOverview : StandardViewDefinitions::GeneralView {
			satisfy costViewpoint;
			expose UseCases::**;
		}
		view requirementTable : StandardViewDefinitions::GridView {
			expose Requirements::**;
		}
		view modelTree : StandardViewDefinitions::BrowserView {
			expose DeliveryDrone::**;
		}
		view shape : StandardViewDefinitions::GeometryView {
			expose Structure::Drone;
		}
		view safetyView {
			expose Structure::Drone;
			expose Structure::**[@SafetyRelevant];
		}
	}

	package Extras {
		doc /* The remaining notation: marks, texts of other languages, variants by reference. */
		private import Structure::FlightController;
		metadata reviewed : Reviewed about Structure::Drone, Requirements::droneNeeds;
		metadata def Checked :> Reviewed;
		constraint def ChargePositive {
			in charge : Real;
			rep inOcl language "ocl" /* self.charge > 0 */
			charge > 0.0
		}
		part bigBattery : Structure::Battery;
		part smallBattery : Structure::Battery;
		variation part batteryChoice : Structure::Battery {
			variant bigBattery;
			variant smallBattery;
		}
		package SafetyParts {
			public import Structure::**;
			filter @SafetyRelevant;
		}
		enum fallback : FlightMode = FlightMode::returnHome;
		item spareParcel : Parcel;
		attribute home : GeoPoint;
	}
}
