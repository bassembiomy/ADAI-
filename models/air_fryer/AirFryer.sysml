package <AF> AirFryer {
	doc /* Reference model of the air fryer with a large drawer and a movable divider, after the design in 3D Builds. */
	public import AirFryerLibrary::*;
	private import ScalarValues::*;

	package Requirements {
		doc /* What the design asks for. Every requirement tells where it comes from. */
		concern twoDishesAtOnce {
			doc /* Cook two different dishes at the same time, each at its own temperature, or one large dish. */
			stakeholder user;
		}
		concern safeUse {
			doc /* No finger reaches the fan or the heater, nothing heats with the drawer open, no part gets too hot. */
			stakeholder user;
		}
		concern repeatableBuild {
			doc /* Every unit is built in the same order and tested. */
			stakeholder factory;
		}
		requirement <'AF-0'> airFryerNeeds {
			doc /* The air fryer shall cook two dishes at once or one large dish, safely, and be built the same way every time. */
			subject fryer : Structure::AirFryer = Structure::airFryer;
			frame twoDishesAtOnce;
			frame safeUse;
			frame repeatableBuild;
			requirement <'F'> function {
				doc /* The air fryer shall take the food of both cooking scenes. */
				requirement <'F-1'> drawerTravel {
					doc /* The drawer shall open by at least 235 mm. */
					metadata Source {
						basis = Basis::stated;
						place = "Try it, expected result of both scenes";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					attribute minimum : LengthValue = 235.0 [mm];
					require constraint opensFarEnough { fryer.drawerTravel >= minimum }
				}
				requirement <'F-2'> panSize {
					doc /* The pan shall be at least 320 mm wide and 110 mm high, for two dishes or a whole chicken. */
					metadata Source {
						basis = Basis::stated;
						place = "Try it, inputs of both scenes";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					attribute minimumWidth : LengthValue = 320.0 [mm];
					attribute minimumHeight : LengthValue = 110.0 [mm];
					require constraint wideEnough { fryer.drawer.pan.width >= minimumWidth }
					require constraint highEnough { fryer.drawer.pan.height >= minimumHeight }
				}
				requirement <'F-3'> dividerMoves {
					doc /* The divider shall go into its guides and out of them easily. */
					metadata Source {
						basis = Basis::calculated;
						place = "Build it, step 25; edge of 2.2 mm in a gap of 2.8 mm";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					require constraint edgeFits { fryer.drawer.divider.edgeThickness < fryer.drawer.guideFront.gap }
				}
				requirement <'F-4'> airUnderFood {
					doc /* The holes of the crisper plates shall be 5 to 9 mm wide. */
					metadata Source {
						basis = Basis::stated;
						place = "Build it, inputs; crisper.part";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					require constraint notTooSmall { fryer.drawer.leftPlate.holeDiameter >= 5.0 [mm] }
					require constraint notTooLarge { fryer.drawer.leftPlate.holeDiameter <= 9.0 [mm] }
				}
				requirement <'F-5'> drawerLoad {
					doc /* The drawer shall run smoothly with a load of 5 kg. */
					metadata Source {
						basis = Basis::stated;
						place = "Build it, step 33; result of a test";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					attribute runsSmoothly : Boolean;
					require constraint smooth { runsSmoothly }
				}
				requirement <'F-6'> foodWithinTestedLoad {
					doc /* The food of each cooking scene shall not weigh more than the tested load. */
					metadata Source {
						basis = Basis::calculated;
						place = "Try it, masses of the food; Build it, step 33";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					attribute testedLoad : MassValue = 5.0 [kg];
					require constraint twoDishes { Context::twoDishes.mass <= testedLoad }
					require constraint chicken { Context::wholeChicken.mass <= testedLoad }
				}
				requirement <'F-7'> zoneTemperature {
					doc /* Each zone shall reach its own set temperature. */
					metadata Source {
						basis = Basis::stated;
						place = "Build it, step 35; baffle.part; result of a test";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					attribute leftReached : Boolean;
					attribute rightReached : Boolean;
					require constraint bothReached { leftReached and rightReached }
				}
			}
			requirement <'S'> safety {
				doc /* The air fryer shall be safe for its user, electrically and by temperature. */
				requirement <'S-1'> drawerInterlock {
					doc /* Heaters and fans shall be off while the drawer is open. Decided by the control chart, started with the drawer open and the start key pressed. */
					metadata Source {
						basis = Basis::stated;
						place = "door_switch.part; Build it, steps 16 and 35";
					}
					attribute heatersOn : Boolean;
					require constraint heatersOff { not heatersOn }
				}
				requirement <'S-2'> switchRating {
					doc /* The drawer switch shall carry the current of all heaters and fans at mains voltage. */
					metadata Source {
						basis = Basis::calculated;
						place = "door_switch.part, heater.part, motor.part";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					require constraint currentCarried { fryer.heatBox.drawerSwitch.ratedCurrent >= fryer.loadCurrent }
					require constraint voltageCarried { fryer.heatBox.drawerSwitch.ratedVoltage >= fryer.mainsVoltage }
				}
				requirement <'S-3'> fuseRating {
					doc /* The thermal fuse of a zone shall carry the current of the heater of the zone. */
					metadata Source {
						basis = Basis::calculated;
						place = "thermal_fuse.part, heater.part";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					require constraint carried { fryer.heatBox.leftFuse.ratedCurrent >= fryer.heaterCurrent }
				}
				requirement <'S-4'> fuseAboveSetting {
					doc /* The thermal fuse shall not open at the temperature shown on the panel. */
					metadata Source {
						basis = Basis::calculated;
						place = "thermal_fuse.part (240 C), lens.part (200 C)";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					require constraint above { fryer.heatBox.leftFuse.openingTemperature > fryer.housing.controlBoard.shownTemperature }
				}
				requirement <'S-5'> sensorRange {
					doc /* The sensor shall still measure at the temperature that opens the fuse. */
					metadata Source {
						basis = Basis::calculated;
						place = "sensor.part (300 C), thermal_fuse.part (240 C)";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					require constraint inRange { fryer.heatBox.leftSensor.maximumTemperature >= fryer.heatBox.leftFuse.openingTemperature }
				}
				requirement <'S-6'> fingerGuard {
					doc /* The openings of the fan guard shall not be wider than 6 mm. */
					metadata Source {
						basis = Basis::stated;
						place = "guard.part";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					attribute maximum : LengthValue = 6.0 [mm];
					require constraint narrow { fryer.heatBox.leftGuard.openingWidth <= maximum }
				}
				requirement <'S-7'> flameClass {
					doc /* The body and the tray of the electronics shall be of material class UL94 V-0. The supplier proves it with a certificate. */
					metadata Source {
						basis = Basis::stated;
						place = "Build it, list to buy";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					require constraint body { fryer.housing.bodyShell.material.flameClass == FlameClass::v0 }
					require constraint tray { fryer.housing.tray.material.flameClass == FlameClass::v0 }
				}
				requirement <'S-8'> routineElectricalTest {
					doc /* Every unit shall pass the earth, high-voltage and leakage tests of IEC 60335-1. */
					metadata Source {
						basis = Basis::stated;
						place = "Build it, step 34; result of a test";
					}
					attribute earthPassed : Boolean;
					attribute insulationPassed : Boolean;
					attribute leakagePassed : Boolean;
					require constraint allPassed { earthPassed and insulationPassed and leakagePassed }
				}
				requirement <'S-9'> plasticTemperature {
					doc /* Body, handle, base and boards shall stay below the limit of their material at the highest setting. */
					metadata Source {
						basis = Basis::stated;
						place = "Build it, before you start; the limits are not in the design";
					}
					attribute measured : CelsiusTemperatureValue;
					attribute limit : CelsiusTemperatureValue;
					require constraint belowLimit { measured <= limit }
				}
				requirement <'S-10'> wireTemperature {
					doc /* Wires of heaters and motors shall stand at least 180 C. */
					metadata Source {
						basis = Basis::stated;
						place = "Build it, list to buy";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					attribute minimum : CelsiusTemperatureValue = 180.0 ['°C'];
					require constraint heatProof { fryer.heatBox.wire.maximumTemperature >= minimum }
				}
			}
			requirement <'E'> design {
				doc /* The parts shall fit each other. */
				requirement <'E-1'> relayRating {
					doc /* Each relay output shall carry the power of its heater. */
					metadata Source {
						basis = Basis::calculated;
						place = "power_board.part, heater.part";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					require constraint carried { fryer.housing.powerBoard.relayPower >= fryer.heatBox.leftHeater.power }
				}
				requirement <'E-2'> panAirGap {
					doc /* An air gap of at least 3 mm shall separate the hot pan from the front plate. */
					metadata Source {
						basis = Basis::stated;
						place = "plate.part";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					attribute minimum : LengthValue = 3.0 [mm];
					require constraint separated { fryer.drawer.frontPlate.airGap >= minimum }
				}
				requirement <'E-3'> fanVoltage {
					doc /* Fan motors and heaters shall be rated for the mains voltage. */
					metadata Source {
						basis = Basis::calculated;
						place = "motor.part, heater.part";
					}
					subject fryer : Structure::AirFryer = Structure::airFryer;
					require constraint motorRated { fryer.heatBox.leftMotor.ratedVoltage == fryer.mainsVoltage }
					require constraint heaterRated { fryer.heatBox.leftHeater.ratedVoltage == fryer.mainsVoltage }
				}
			}
		}
	}

	package Context {
		doc /* Who uses the air fryer, with what food, and what they say to each other. */
		part def User;
		part def FactoryTester;
		item twoDishes : Food {
			doc /* Scene 1: four chicken pieces of 110 g on the left, sixteen chips of 9 g on the right. */
			attribute redefines mass = 4 * 0.11 [kg] + 16 * 0.009 [kg];
		}
		item wholeChicken : Food {
			doc /* Scene 2: one chicken, with the divider taken out. */
			attribute redefines mass = 1.2 [kg];
		}
		part def CookingScene {
			doc /* The messages of a cooking scene. */
			part user : User;
			part fryer : Structure::AirFryer;
			message closing of CloseDrawer from user to fryer;
			message starting of PressStart from user to fryer;
			message started of Beep from fryer to user;
			message opening of OpenDrawer from user to fryer;
			message finished of Beep from fryer to user;
		}
	}

	package Structure {
		doc /* The product tree: three groups and the parts of the design. */
		private import Parts::*;
		part def AirFryer {
			doc /* Air fryer with a large drawer and a movable divider. */
			constant attribute mainsVoltage : ElectricPotentialValue = 230.0 [V];
			attribute drawerTravel : LengthValue = 240.0 [mm];
			derived attribute loadPower : PowerValue = heatBox.leftHeater.power + heatBox.rightHeater.power + heatBox.leftMotor.power + heatBox.rightMotor.power;
			derived attribute loadCurrent : ElectricCurrentValue = loadPower / mainsVoltage;
			derived attribute heaterCurrent : ElectricCurrentValue = heatBox.leftHeater.power / mainsVoltage;
			derived attribute boughtMass : MassValue = housing.powerBoard.mass + housing.controlBoard.mass + housing.cordGland.mass + 2 * heatBox.leftMotor.mass + 2 * heatBox.leftHeater.mass + 2 * heatBox.leftSensor.mass + 2 * heatBox.leftFuse.mass + heatBox.drawerSwitch.mass + heatBox.backWool.mass + 2 * heatBox.leftWool.mass;
			part housing : Housing;
			part heatBox : HeatBox;
			part drawer : Drawer;
			part linerScrew : Screw [6] {
				attribute redefines diameter = 4.0 [mm];
				attribute redefines length = 8.0 [mm];
			}
			connection heatBoxJoint : ScrewedJoint connect heatBox.liner to housing.base {
				attribute redefines screws = 6;
			}
			connection leftSlide : SlidingJoint connect drawer.pan to heatBox.leftRunner {
				attribute redefines travel = 240.0 [mm];
			}
			connection rightSlide : SlidingJoint connect drawer.pan to heatBox.rightRunner {
				attribute redefines travel = 240.0 [mm];
			}
			connection closingSeal : RestingJoint connect drawer.gasket to heatBox.frontFrame;
			connection switchPin : RestingJoint connect drawer.drawerFront to heatBox.drawerSwitch;
			interface switchFeed : PowerLink connect housing.powerBoard.loadFeed to heatBox.drawerSwitch.input {
				metadata Source {
					basis = Basis::assumed;
					place = "The switch is in series with heaters and fans; the design has no circuit drawing.";
				}
			}
			interface switchedFeed : PowerLink connect heatBox.drawerSwitch.output to housing.powerBoard.switchedFeed {
				metadata Source {
					basis = Basis::assumed;
					place = "The switch is in series with heaters and fans; the design has no circuit drawing.";
				}
			}
			interface leftFusePower : PowerLink connect housing.powerBoard.leftHeaterOut to heatBox.leftFuse.input;
			interface leftFanPower : PowerLink connect housing.powerBoard.leftFanOut to heatBox.leftMotor.supply;
			interface leftMeasurement : SensorLink connect heatBox.leftSensor.output to housing.controlBoard.leftTemperature {
				metadata Source {
					basis = Basis::assumed;
					place = "The design has no circuit drawing.";
				}
			}
			interface rightFusePower : PowerLink connect housing.powerBoard.rightHeaterOut to heatBox.rightFuse.input;
			interface rightFanPower : PowerLink connect housing.powerBoard.rightFanOut to heatBox.rightMotor.supply;
			interface rightMeasurement : SensorLink connect heatBox.rightSensor.output to housing.controlBoard.rightTemperature {
				metadata Source {
					basis = Basis::assumed;
					place = "The design has no circuit drawing.";
				}
			}
		}
		part airFryer : AirFryer;
		part def Housing {
			doc /* Base, body and electronics. */
			part base : Base;
			part floorShield : FloorShield;
			part foot : Foot [4];
			part bodyShell : BodyShell;
			part touchPanel : TouchPanel;
			part tray : ElectronicsTray;
			part powerBoard : PowerBoard;
			part controlBoard : ControlBoard;
			part powerCord : PowerCord;
			part cordGland : CordGland;
			part ratingPlate : RatingPlate;
			part bodyScrew : Screw [8] {
				attribute redefines diameter = 4.0 [mm];
				attribute redefines length = 20.0 [mm];
			}
			part trayScrew : Screw [4] {
				attribute redefines diameter = 4.0 [mm];
				attribute redefines length = 14.0 [mm];
			}
			part boardScrew : Screw [6] {
				doc /* ST3, boards on the tray. Bought, not drawn. */
				attribute redefines diameter = 3.0 [mm];
				attribute redefines length = 8.0 [mm];
			}
			connection footFit : PressedJoint connect foot to base;
			connection shieldSeat : RestingJoint connect floorShield to base;
			connection bodyJoint : ScrewedJoint connect bodyShell to base {
				attribute redefines screws = 8;
			}
			connection trayJoint : ScrewedJoint connect tray to bodyShell {
				attribute redefines screws = 4;
			}
			connection boardJoint : ScrewedJoint connect powerBoard to tray {
				attribute redefines screws = 4;
			}
			connection controlJoint : ScrewedJoint connect controlBoard to tray {
				attribute redefines screws = 2;
			}
			connection panelGlue : GluedJoint connect touchPanel to bodyShell;
			connection glandFit : PressedJoint connect cordGland to bodyShell;
			interface mainsSupply : PowerLink connect powerCord.output to powerBoard.mains;
			interface boardSupply : PowerLink connect powerBoard.lowVoltage to controlBoard.supply {
				metadata Source {
					basis = Basis::calculated;
					place = "power_board.part: 5 V supply";
				}
			}
			interface boardCommand : CommandLink connect controlBoard.command to powerBoard.command {
				metadata Source {
					basis = Basis::assumed;
					place = "The design has no circuit drawing.";
				}
			}
		}
		part def HeatBox {
			doc /* The group that is built around the liner. Zone 1 is on the left, zone 2 on the right. */
			part liner : Liner;
			part linerBack : LinerBack;
			part roofBaffle : RoofBaffle;
			part exhaustDuct : ExhaustDuct;
			part frontFrame : FrontFrame;
			part leftRunner : Runner;
			part rightRunner : Runner;
			part motorBracket : MotorBracket;
			part leftMotor : FanMotor;
			part leftHeater : Heater;
			part leftGuard : FanGuard;
			part leftSensor : TemperatureSensor;
			part leftFuse : ThermalFuse;
			part leftHotFan : FanWheel {
				attribute redefines diameter = 126.0 [mm];
				attribute redefines bladeHeight = 14.0 [mm];
			}
			part leftCoolingFan : FanWheel {
				attribute redefines diameter = 80.0 [mm];
				attribute redefines bladeHeight = 8.0 [mm];
			}
			part rightMotor : FanMotor;
			part rightHeater : Heater;
			part rightGuard : FanGuard;
			part rightSensor : TemperatureSensor;
			part rightFuse : ThermalFuse;
			part rightHotFan : FanWheel {
				attribute redefines diameter = 126.0 [mm];
				attribute redefines bladeHeight = 14.0 [mm];
			}
			part rightCoolingFan : FanWheel {
				attribute redefines diameter = 80.0 [mm];
				attribute redefines bladeHeight = 8.0 [mm];
			}
			part drawerSwitch : DrawerSwitch;
			part backWool : BackWool;
			part leftWool : SideWool;
			part rightWool : SideWool;
			part wire : HeaterWire;
			part frameScrew : Screw [4] {
				attribute redefines diameter = 4.0 [mm];
				attribute redefines length = 9.0 [mm];
			}
			part assemblyScrew : Screw [24] {
				doc /* With lock nut, for motor bracket, guards, heaters, fuses and earth. Bought, not drawn. */
				attribute redefines diameter = 4.0 [mm];
				attribute redefines length = 8.0 [mm];
			}
			part motorScrew : Screw [4] {
				doc /* Motors on their bracket. Bought, not drawn. */
				attribute redefines diameter = 4.0 [mm];
				attribute redefines length = 8.0 [mm];
			}
			part frameSideScrew : Screw [4] {
				doc /* ST4 countersunk, sides of the front frame. Bought, not drawn. */
				attribute redefines diameter = 4.0 [mm];
				attribute redefines length = 9.5 [mm];
			}
			connection backWeld : WeldedJoint connect linerBack to liner;
			connection leftRunnerWeld : WeldedJoint connect leftRunner to liner;
			connection rightRunnerWeld : WeldedJoint connect rightRunner to liner;
			connection baffleWeld : WeldedJoint connect roofBaffle to liner;
			connection ductWeld : WeldedJoint connect exhaustDuct to linerBack;
			connection frameJoint : ScrewedJoint connect frontFrame to liner {
				attribute redefines screws = 8;
			}
			connection leftMotorJoint : ScrewedJoint connect leftMotor to motorBracket {
				attribute redefines screws = 2;
			}
			connection leftHotFanFit : PressedJoint connect leftHotFan to leftMotor;
			connection leftCoolingFanFit : PressedJoint connect leftCoolingFan to leftMotor;
			connection bracketJoint : ScrewedJoint connect motorBracket to liner;
			connection leftGuardJoint : ScrewedJoint connect leftGuard to liner {
				attribute redefines screws = 4;
			}
			connection leftHeaterJoint : ScrewedJoint connect leftHeater to liner {
				attribute redefines screws = 2;
			}
			connection leftFuseJoint : ScrewedJoint connect leftFuse to liner;
			connection leftSensorSeat : RestingJoint connect leftSensor to liner;
			connection leftWoolSeat : RestingJoint connect leftWool to liner;
			connection rightGuardJoint : ScrewedJoint connect rightGuard to liner {
				attribute redefines screws = 4;
			}
			connection rightHeaterJoint : ScrewedJoint connect rightHeater to liner {
				attribute redefines screws = 2;
			}
			connection rightFuseJoint : ScrewedJoint connect rightFuse to liner;
			connection rightSensorSeat : RestingJoint connect rightSensor to liner;
			connection rightWoolSeat : RestingJoint connect rightWool to liner;
			connection backWoolTape : GluedJoint connect backWool to linerBack;
			connection switchSeat : RestingJoint connect drawerSwitch to frontFrame;
			interface leftHeaterPower : PowerLink connect leftFuse.output to leftHeater.supply;
			connection rightMotorJoint : ScrewedJoint connect rightMotor to motorBracket {
				attribute redefines screws = 2;
			}
			connection rightHotFanFit : PressedJoint connect rightHotFan to rightMotor;
			connection rightCoolingFanFit : PressedJoint connect rightCoolingFan to rightMotor;
			interface rightHeaterPower : PowerLink connect rightFuse.output to rightHeater.supply;
		}
		part def Drawer {
			doc /* The group that slides out with the pan. */
			part pan : Pan;
			part leftPlate : CrisperPlate;
			part rightPlate : CrisperPlate;
			part guideFront : DividerGuide;
			part guideBack : DividerGuide;
			part divider : Divider;
			part dividerCap : DividerCap;
			part frontPlate : FrontPlate;
			part handleBracket : HandleBracket;
			part handle : Handle;
			part gripRecess : GripRecess;
			part drawerFront : DrawerFront;
			part gasket : Gasket;
			part weldNut : WeldNut [4];
			part panScrew : Screw [4] {
				attribute redefines diameter = 5.0 [mm];
				attribute redefines length = 12.0 [mm];
			}
			part frontScrew : Screw [6] {
				attribute redefines diameter = 4.0 [mm];
				attribute redefines length = 14.0 [mm];
			}
			connection leftPlateSeat : RestingJoint connect leftPlate to pan;
			connection rightPlateSeat : RestingJoint connect rightPlate to pan;
			connection frontGuideWeld : WeldedJoint connect guideFront to pan;
			connection backGuideWeld : WeldedJoint connect guideBack to pan;
			connection dividerFront : RestingJoint connect divider to guideFront;
			connection dividerBack : RestingJoint connect divider to guideBack;
			connection capFit : PressedJoint connect dividerCap to divider;
			connection handleJoint : ScrewedJoint connect handleBracket to pan {
				attribute redefines screws = 4;
			}
			connection frontJoint : ScrewedJoint connect drawerFront to frontPlate {
				attribute redefines screws = 6;
			}
			connection gasketGlue : GluedJoint connect gasket to frontPlate;
			connection plateJoint : ScrewedJoint connect frontPlate to pan {
				attribute redefines screws = 4;
			}
			connection nutWeld : WeldedJoint connect weldNut to handleBracket;
			connection recessSeat : RestingJoint connect gripRecess to drawerFront;
			connection handleMould : PressedJoint connect handle to handleBracket;
		}
	}

	package Parts {
		doc /* One definition for each part file and each bought item of the design. */
		part def Base {
			doc /* Carries the heat box. Cold air enters from below. */
			attribute material : Material = Materials::pbtGf30;
			attribute process : Process = Process::injectionMoulding;
			attribute wall : LengthValue = 3.5 [mm];
		}
		part def BodyShell {
			doc /* Outer body. Has the vents for the motors and the outlet of the hot air at the back. */
			attribute material : Material = Materials::pcAbsV0;
			attribute process : Process = Process::injectionMoulding;
			attribute wall : LengthValue = 2.8 [mm];
			attribute width : LengthValue = 420.0 [mm];
			attribute depth : LengthValue = 400.0 [mm];
			attribute ventSlotWidth : LengthValue = 4.0 [mm];
		}
		part def ElectronicsTray {
			doc /* Carries the power board and the control board away from the heat. */
			attribute material : Material = Materials::pcAbsV0;
			attribute process : Process = Process::injectionMoulding;
			attribute wall : LengthValue = 2.0 [mm];
		}
		part def TouchPanel {
			doc /* One flat strip in the top; the symbols are printed from behind. */
			attribute material : Material = Materials::polycarbonate;
			attribute process : Process = Process::injectionMoulding;
		}
		part def PowerBoard {
			doc /* Two relay outputs for the heaters, two fan outputs, 5 V supply. */
			attribute designation : String = "Power board, 2 x 850 W relay outputs, 2 fan outputs, 5 V supply, fused";
			attribute mass : MassValue = 0.18 [kg];
			attribute relayPower : PowerValue = 850.0 [W];
			port mains : ~PowerPort;
			port loadFeed : PowerPort;
			port switchedFeed : ~PowerPort;
			port leftHeaterOut : PowerPort;
			port rightHeaterOut : PowerPort;
			port leftFanOut : PowerPort;
			port rightFanOut : PowerPort;
			port lowVoltage : PowerPort {
				attribute redefines voltage = 5.0 [V];
			}
			port command : ~CommandPort;
		}
		part def ControlBoard {
			doc /* Touch keys and LED display: one key and one setting per zone, power key and start key. */
			attribute designation : String = "Capacitive touch and LED display board, 232 x 40 mm";
			attribute mass : MassValue = 0.06 [kg];
			attribute shownTemperature : CelsiusTemperatureValue = 200.0 ['°C'];
			attribute shownTime : DurationValue = 15.0 [min];
			port supply : ~PowerPort;
			port leftTemperature : ~SensorPort;
			port rightTemperature : ~SensorPort;
			port command : CommandPort;
			exhibit state operation : Behavior::CookingStates;
		}
		part def CordGland {
			doc /* Holds the power cord in a 16 mm hole. */
			attribute designation : String = "Strain relief bushing for H05VV-F 3G1.0 cable with earth, 16 mm hole";
			attribute mass : MassValue = 0.008 [kg];
		}
		part def PowerCord {
			doc /* Mains cable with an earthed plug. */
			attribute designation : String = "H05VV-F 3G1.0 with earthed plug";
			port output : PowerPort {
				attribute redefines voltage = 230.0 [V];
			}
		}
		part def Foot {
			doc /* Rubber foot, pushed in from below. */
			attribute designation : String = "Push-in rubber foot, 26 mm, stem 10 mm";
			attribute material : Material = Materials::silicone60;
		}
		part def RatingPlate {
			doc /* Rating and hot-surface warning. */
			attribute designation : String = "Rating and hot-surface warning plate";
		}
		part def Liner {
			doc /* Roof and two sides of the heat box, bent from one sheet. The rear holes are slots, so the sheet can expand. */
			attribute material : Material = Materials::aluminizedSteel;
			attribute process : Process = Process::laserAndBend;
			attribute sheet : LengthValue = 0.8 [mm];
		}
		part def LinerBack {
			doc /* Back wall of the heat box. */
			attribute material : Material = Materials::aluminizedSteel;
			attribute process : Process = Process::laserAndBend;
			attribute sheet : LengthValue = 0.8 [mm];
		}
		part def FloorShield {
			doc /* Protects the plastic base from the heat of the drawer. */
			attribute material : Material = Materials::aluminizedSteel;
			attribute process : Process = Process::laserAndBend;
			attribute sheet : LengthValue = 0.8 [mm];
		}
		part def RoofBaffle {
			doc /* Continues the divider up to the roof, so each zone keeps its own temperature. */
			attribute material : Material = Materials::aluminizedSteel;
			attribute process : Process = Process::laserAndBend;
			attribute sheet : LengthValue = 0.8 [mm];
		}
		part def ExhaustDuct {
			doc /* Leads the hot air to the rear vents without touching the plastic. */
			attribute material : Material = Materials::aluminizedSteel;
			attribute process : Process = Process::laserAndBend;
			attribute sheet : LengthValue = 0.6 [mm];
		}
		part def FrontFrame {
			doc /* Separates the hot box from the plastic body. The gasket closes on it. */
			attribute material : Material = Materials::ppsGf40;
			attribute process : Process = Process::injectionMoulding;
			attribute thickness : LengthValue = 3.0 [mm];
		}
		part def Runner {
			doc /* C channel: the lower lip carries the drawer, the upper lip keeps it level. A tongue catches the closed drawer. */
			attribute material : Material = Materials::stainless304;
			attribute process : Process = Process::laserAndBend;
			attribute sheet : LengthValue = 2.0 [mm];
		}
		part def MotorBracket {
			doc /* Lifts the motors off the hot roof and leaves a path for the cooling air. */
			attribute material : Material = Materials::dc01Zinc;
			attribute process : Process = Process::laserAndBend;
			attribute sheet : LengthValue = 1.2 [mm];
		}
		part def FanGuard {
			doc /* Keeps fingers and food away from the heater and the fan. */
			attribute material : Material = Materials::stainless304;
			attribute process : Process = Process::stamping;
			attribute sheet : LengthValue = 1.0 [mm];
			attribute openingWidth : LengthValue = 6.0 [mm];
		}
		part def FanWheel {
			doc /* Ten blades under a disc push the air outwards. */
			attribute material : Material = Materials::aluminium5052;
			attribute process : Process = Process::stamping;
			attribute diameter : LengthValue;
			attribute bladeHeight : LengthValue;
		}
		part def FanMotor {
			doc /* Drives a hot-air fan below and a cooling fan above, on one shaft. */
			attribute designation : String = "Shaded-pole or BLDC fan motor, 230 V 50 Hz, 25 W, class H, shaft 6 mm";
			attribute mass : MassValue = 0.42 [kg];
			attribute power : PowerValue = 25.0 [W];
			attribute ratedVoltage : ElectricPotentialValue = 230.0 [V];
			port supply : ~PowerPort;
		}
		part def Heater {
			doc /* Tubular heater with two rings. */
			attribute designation : String = "Tubular heater, Incoloy 840, 6.5 mm, 230 V 850 W, rings 150/100 mm";
			attribute mass : MassValue = 0.19 [kg];
			attribute power : PowerValue = 850.0 [W];
			attribute ratedVoltage : ElectricPotentialValue = 230.0 [V];
			port supply : ~PowerPort;
		}
		part def TemperatureSensor {
			doc /* One per zone. */
			attribute designation : String = "NTC 100k, stainless probe 4 mm, 300 C, one per zone";
			attribute mass : MassValue = 0.005 [kg];
			attribute maximumTemperature : CelsiusTemperatureValue = 300.0 ['°C'];
			port output : SensorPort;
		}
		part def ThermalFuse {
			doc /* One per zone, in series with the heater of the zone. Opens for good when the sheet gets too hot. */
			attribute designation : String = "Thermal fuse 240 C, 16 A, screw lug, one per zone in series";
			attribute mass : MassValue = 0.006 [kg];
			attribute openingTemperature : CelsiusTemperatureValue = 240.0 ['°C'];
			attribute ratedCurrent : ElectricCurrentValue = 16.0 [A];
			port input : ~PowerPort;
			port output : PowerPort;
		}
		part def DrawerSwitch {
			doc /* Cuts the heaters and the fans as soon as the drawer opens. */
			attribute designation : String = "Snap-action microswitch, 16 A 250 V, 150 C, normally open";
			attribute mass : MassValue = 0.008 [kg];
			attribute ratedCurrent : ElectricCurrentValue = 16.0 [A];
			attribute ratedVoltage : ElectricPotentialValue = 250.0 [V];
			attribute closed : Boolean := false;
			port input : ~PowerPort;
			port output : PowerPort;
		}
		part def BackWool {
			doc /* Insulation behind the heat box, foil towards the sheet. */
			attribute designation : String = "Glass wool blanket, 9 mm, 64 kg/m3, foil faced, 300 x 130 mm";
			attribute mass : MassValue = 0.023 [kg];
		}
		part def SideWool {
			doc /* Insulation beside the heat box, foil towards the sheet. */
			attribute designation : String = "Glass wool blanket, 9 mm, 64 kg/m3, foil faced, 245 x 175 mm";
			attribute mass : MassValue = 0.025 [kg];
		}
		part def HeaterWire {
			doc /* For heaters and motors. */
			attribute designation : String = "Silicone wire with glass fibre sleeve, 0.75 and 1.0 mm2";
			attribute maximumTemperature : CelsiusTemperatureValue = 180.0 ['°C'];
		}
		part def Pan {
			doc /* Deep-drawn pan with a rounded floor that is easy to clean. Its side rim runs in the runners. */
			attribute material : Material = Materials::dc04;
			attribute process : Process = Process::deepDrawing;
			attribute width : LengthValue = 336.0 [mm];
			attribute height : LengthValue = 118.0 [mm];
			attribute sheet : LengthValue = 1.2 [mm];
		}
		part def CrisperPlate {
			doc /* Lifts the food, so the air passes under it. Non-stick coated. */
			attribute material : Material = Materials::dc01;
			attribute process : Process = Process::stamping;
			attribute sheet : LengthValue = 1.0 [mm];
			attribute holeDiameter : LengthValue = 7.0 [mm];
		}
		part def Divider {
			doc /* Drops into the guides and splits the drawer into two zones. No sharp edge. Non-stick coated. */
			attribute material : Material = Materials::dc01;
			attribute process : Process = Process::laserAndBend;
			attribute sheet : LengthValue = 1.0 [mm];
			attribute edgeThickness : LengthValue = 2.2 [mm];
		}
		part def DividerCap {
			doc /* Closes the gap above the divider and is its grip, once cooled down. */
			attribute material : Material = Materials::foodSilicone70;
			attribute process : Process = Process::moulding;
		}
		part def DividerGuide {
			doc /* U channel, spot-welded to the wall of the pan. */
			attribute material : Material = Materials::dc01;
			attribute process : Process = Process::laserBendWeld;
			attribute gap : LengthValue = 2.8 [mm];
		}
		part def FrontPlate {
			doc /* Four raised pads leave an air gap between the hot pan and this plate. */
			attribute material : Material = Materials::dc01Zinc;
			attribute process : Process = Process::laserAndStamp;
			attribute sheet : LengthValue = 1.5 [mm];
			attribute airGap : LengthValue = 3.0 [mm];
		}
		part def HandleBracket {
			doc /* Carries the load of the drawer from the hand to the pan, without relying on plastic. */
			attribute material : Material = Materials::s355Zinc;
			attribute process : Process = Process::laserBendWeld;
			attribute sheet : LengthValue = 2.5 [mm];
		}
		part def Handle {
			doc /* Moulded over the handle bracket. */
			attribute material : Material = Materials::pbtGf30;
			attribute process : Process = Process::insertMoulding;
		}
		part def GripRecess {
			doc /* The hollow for the fingers; insulates the hand from the sheet. */
			attribute material : Material = Materials::pbtGf30;
			attribute process : Process = Process::injectionMoulding;
			attribute wall : LengthValue = 2.5 [mm];
		}
		part def DrawerFront {
			doc /* Visible front. A pin on its back presses the drawer switch. */
			attribute material : Material = Materials::pbtGf30;
			attribute process : Process = Process::injectionMoulding;
			attribute wall : LengthValue = 2.8 [mm];
		}
		part def Gasket {
			doc /* Keeps the hot air in between the front and the frame, and softens the closing. */
			attribute material : Material = Materials::silicone60;
			attribute process : Process = Process::moulding;
		}
		part def Screw {
			doc /* A2 stainless screw. */
			attribute designation : String = "Screw, A2 stainless";
			attribute diameter : LengthValue;
			attribute length : LengthValue;
		}
		part def WeldNut {
			doc /* Welded into the handle bracket. */
			attribute designation : String = "Weld nut M5";
		}
	}

	package Behavior {
		doc /* How the air fryer works and how it is built. */
		state def CookingStates {
			doc /* The states of the unit. The control board has the chart for simulation and code. */
			entry; then drawerOpen;
			state drawerOpen;
			state ready;
			state cooking {
				do action circulate : CirculateHotAir;
			}
			state finished {
				entry action beep;
			}
			transition closed first drawerOpen accept CloseDrawer then ready;
			transition started first ready accept PressStart then cooking;
			transition interrupted first cooking accept OpenDrawer then drawerOpen;
			transition timeOver first cooking accept after 20 [min] then finished;
			transition opened first ready accept OpenDrawer then drawerOpen;
			transition emptied first finished accept OpenDrawer then drawerOpen;
		}
		action def CirculateHotAir {
			doc /* The path of the air in one zone. */
			action heatAir {
				out item warm : HotAir;
			}
			action blowAir {
				in item warm : HotAir;
				out item blown : HotAir;
			}
			action passUnderFood {
				in item blown : HotAir;
				out item used : HotAir;
			}
			action leaveAtBack {
				in item used : HotAir;
			}
			succession flow warmFlow of HotAir from heatAir.warm to blowAir.warm;
			succession flow blownFlow of HotAir from blowAir.blown to passUnderFood.blown;
			succession flow usedFlow of HotAir from passUnderFood.used to leaveAtBack.used;
		}
		action def CookInTwoZones {
			doc /* Scene 1 of the design: 180 C, 20 min. */
			in item food : Food;
			action insertDivider;
			fork split;
			action loadLeftZone;
			action loadRightZone;
			join loaded;
			action closeDrawer;
			action pressStart;
			action cook : CirculateHotAir;
			action openDrawer;
			first start then insertDivider;
			first insertDivider then split;
			first split then loadLeftZone;
			first split then loadRightZone;
			first loadLeftZone then loaded;
			first loadRightZone then loaded;
			first loaded then closeDrawer;
			first closeDrawer then pressStart;
			first pressStart then cook;
			first cook then openDrawer;
			first openDrawer then done;
		}
		action def CookWholeChicken {
			doc /* Scene 2 of the design: the divider is taken out. */
			in item food : Food;
			action removeDivider;
			action loadPan;
			action closeDrawer;
			action pressStart;
			action cook : CirculateHotAir;
			action openDrawer;
			first start then removeDivider;
			first removeDivider then loadPan;
			first loadPan then closeDrawer;
			first closeDrawer then pressStart;
			first pressStart then cook;
			first cook then openDrawer;
			first openDrawer then done;
		}
		action def BuildHeatBox {
			doc /* Steps 1 to 13 of the build: the heat box. */
			action closeBack {
				doc /* Spot-weld the back wall to the two sides. Check that it is square first. */
			}
			action weldRunners {
				doc /* Spot-weld both runners, parallel and at one height, on a jig. */
			}
			action weldBaffle {
				doc /* Weld the roof baffle in the middle. */
			}
			action weldDuct {
				doc /* Weld the exhaust duct to the back wall. */
			}
			action mountMotors {
				doc /* Two M4 screws per motor through the slots. Tighten after centring the shaft. */
			}
			action mountCoolingFans {
				doc /* Before the bracket: later they cannot be reached. */
			}
			action mountMotorBracket {
				doc /* Two M4 screws with lock nuts per leg. The shaft must turn freely by hand. */
			}
			action mountSensorsAndFuses {
				doc /* One sensor and one fuse per zone; the fuse touches the sheet. Earth screw M4 on bare sheet. */
			}
			action mountHotFans {
				doc /* Lock nut against loosening. The wheel must not touch the roof. */
			}
			action mountHeaters {
				doc /* Terminals through the roof; they must not touch the sheet. */
			}
			action mountGuards {
				doc /* Press by hand: the guard must not touch the fan or the heater. */
			}
			action screwFrontFrame {
				doc /* 4 screws 4 x 9 mm at the top and 4 screws ST4 at the sides, heads below the surface. */
			}
			action mountBackWool {
				doc /* Gloves, glasses and mask: glass wool irritates the skin. Foil towards the sheet. */
			}
			first start then closeBack;
			first closeBack then weldRunners;
			first weldRunners then weldBaffle;
			first weldBaffle then weldDuct;
			first weldDuct then mountMotors;
			first mountMotors then mountCoolingFans;
			first mountCoolingFans then mountMotorBracket;
			first mountMotorBracket then mountSensorsAndFuses;
			first mountSensorsAndFuses then mountHotFans;
			first mountHotFans then mountHeaters;
			first mountHeaters then mountGuards;
			first mountGuards then screwFrontFrame;
			first screwFrontFrame then mountBackWool;
			first mountBackWool then done;
		}
		action def BuildHousing {
			doc /* Steps 14 to 24 of the build: base, electronics and body. */
			action prepareBase {
				doc /* Press the feet in from below and lay the floor shield on its seats. */
			}
			action lowerHeatBox {
				doc /* Tighten the two front screws; turn the four rear ones back a quarter turn, so the sheet can expand. */
			}
			action mountDrawerSwitch {
				doc /* In the front frame, so the pin of the drawer presses it at the end of the travel. In series with heaters and fans. */
			}
			action placeSideWool {
				doc /* Same gloves, glasses and mask. Foil towards the sheet. */
			}
			action mountBoards {
				doc /* Power board below, control board above. 6 screws ST3. Wear an antistatic strap. */
			}
			action screwTray {
				doc /* 4 screws 4 x 14 mm into the body. */
			}
			action glueTouchPanel {
				doc /* A thin closed line of silicone around the window. Let it dry. */
			}
			action fitPowerCord {
				doc /* The earth wire is longer than the others, so it is the last to come under pull. */
			}
			action connectWires {
				doc /* By the approved circuit drawing only. Earth first. Keep wires off the hot roof. */
			}
			action lowerBody {
				doc /* Check that no wire is trapped. */
			}
			action screwBody {
				doc /* 8 screws 4 x 20 mm from below. */
			}
			first start then prepareBase;
			first prepareBase then lowerHeatBox;
			first lowerHeatBox then mountDrawerSwitch;
			first mountDrawerSwitch then placeSideWool;
			first placeSideWool then mountBoards;
			first mountBoards then screwTray;
			first screwTray then glueTouchPanel;
			first glueTouchPanel then fitPowerCord;
			first fitPowerCord then connectWires;
			first connectWires then lowerBody;
			first lowerBody then screwBody;
			first screwBody then done;
		}
		action def BuildDrawer {
			doc /* Steps 25 to 33 of the build: the drawer. */
			action weldGuides {
				doc /* One in front, one at the back, on a jig. The divider must go in and out easily. */
			}
			action coatPan {
				doc /* Food-safe non-stick coating, baked as its data sheet says. */
			}
			action joinHandle {
				doc /* The handle is already moulded over its bracket. */
			}
			action screwHandle {
				doc /* 4 screws 5 x 12 mm from inside the pan. Check the torque on every unit: these screws carry the drawer. */
			}
			action fitRecess {
				doc /* Put the grip recess around the handle. */
			}
			action screwFront {
				doc /* 6 screws 4 x 14 mm from behind. The front holds the recess in place. */
			}
			action glueGasket {
				doc /* A thin unbroken line of heat-resistant glue. */
			}
			action insertPlatesAndDivider {
				doc /* Silicone cap on the divider first, then the divider into its guides. */
			}
			action insertDrawer {
				doc /* Runs smoothly until the catch holds it. Try it with a load of 5 kg too. */
			}
			first start then weldGuides;
			first weldGuides then coatPan;
			first coatPan then joinHandle;
			first joinHandle then screwHandle;
			first screwHandle then fitRecess;
			first fitRecess then screwFront;
			first screwFront then glueGasket;
			first glueGasket then insertPlatesAndDivider;
			first insertPlatesAndDivider then insertDrawer;
			first insertDrawer then done;
		}
		action def TestUnit {
			doc /* Steps 34 and 35 of the build: every unit is tested. */
			action testElectricalSafety {
				doc /* Earth, high-voltage insulation and leakage current, limits of the routine test annex of IEC 60335-1. A failed unit is set aside. */
			}
			action testOperation {
				doc /* Open the drawer while it runs: heaters and fans must stop. Measure the temperature of each zone. */
			}
			action applyRatingPlate {
				doc /* Rating plate and hot-surface warning. */
			}
			first start then testElectricalSafety;
			first testElectricalSafety then testOperation;
			first testOperation then applyRatingPlate;
			first applyRatingPlate then done;
		}
		action def BuildAirFryer {
			doc /* The whole build, in the order of the design. */
			action heatBox : BuildHeatBox;
			action housing : BuildHousing;
			action drawer : BuildDrawer;
			action test : TestUnit;
			first start then heatBox;
			first heatBox then housing;
			first housing then drawer;
			first drawer then test;
			first test then done;
		}
	}

	package UseCases {
		doc /* What people do with the air fryer. */
		use case def CookTwoDishes {
			subject fryer : Structure::AirFryer;
			actor user : Context::User;
			objective {
				doc /* Two dishes are ready at the same time, each from its own zone. */
			}
			include use case setZone : SetZone;
		}
		use case def CookLargeDish {
			subject fryer : Structure::AirFryer;
			actor user : Context::User;
			objective {
				doc /* One large dish, such as a whole chicken, is ready. The divider is out. */
			}
			include use case setZone : SetZone;
		}
		use case def SetZone {
			subject fryer : Structure::AirFryer;
			objective {
				doc /* Temperature and time of a zone are set on the touch panel. */
			}
		}
		use case def TestNewUnit {
			subject fryer : Structure::AirFryer;
			actor tester : Context::FactoryTester;
			objective {
				doc /* The unit has passed the electrical and the operating test. */
			}
		}
	}

	package Allocations {
		doc /* Which part does what. */
		action circulate : Behavior::CirculateHotAir;
		allocate circulate.heatAir to Structure::airFryer.heatBox.leftHeater;
		allocate circulate.blowAir to Structure::airFryer.heatBox.leftHotFan;
		allocate circulate.passUnderFood to Structure::airFryer.drawer.leftPlate;
		allocate circulate.leaveAtBack to Structure::airFryer.heatBox.exhaustDuct;
	}

	package Analysis {
		doc /* Calculations on the values of the design. */
		calc def Current {
			in power : PowerValue;
			in voltage : ElectricPotentialValue;
			return current : ElectricCurrentValue = power / voltage;
		}
		calc heaterCurrent : Current {
			in power = Structure::airFryer.heatBox.leftHeater.power;
			in voltage = Structure::airFryer.mainsVoltage;
		}
		analysis def LoadStudy {
			subject fryer : Structure::AirFryer;
			objective {
				doc /* The current through the drawer switch with both zones on. */
			}
			return current : ElectricCurrentValue = fryer.loadPower / fryer.mainsVoltage;
		}
		analysis loadStudy : LoadStudy {
			subject fryer = Structure::airFryer;
		}
		analysis def BoughtMassStudy {
			subject fryer : Structure::AirFryer;
			objective {
				doc /* The mass of the bought parts that have a mass in the design. */
			}
			return mass : MassValue = fryer.boughtMass;
		}
		analysis boughtMassStudy : BoughtMassStudy {
			subject fryer = Structure::airFryer;
		}
	}

	package Verification {
		doc /* How each requirement is checked. */
		verification inspectTravel {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.function.drawerTravel;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::inspect; }
		}
		verification inspectPan {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.function.panSize;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::inspect; }
		}
		verification inspectDivider {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.function.dividerMoves;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::inspect; }
		}
		verification inspectHoles {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.function.airUnderFood;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::inspect; }
		}
		verification drawerLoadTest {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.function.drawerLoad;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::test; }
		}
		verification analyzeFoodLoad {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.function.foodWithinTestedLoad;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::analyze; }
		}
		verification zoneTemperatureTest {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.function.zoneTemperature;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::test; }
		}
		verification analyzeSwitch {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.safety.switchRating;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::analyze; }
		}
		verification analyzeFuseCurrent {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.safety.fuseRating;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::analyze; }
		}
		verification analyzeFuseTemperature {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.safety.fuseAboveSetting;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::analyze; }
		}
		verification analyzeSensorRange {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.safety.sensorRange;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::analyze; }
		}
		verification inspectGuard {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.safety.fingerGuard;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::inspect; }
		}
		verification inspectCertificate {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.safety.flameClass;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::inspect; }
		}
		verification electricalSafetyTest {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.safety.routineElectricalTest;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::test; }
		}
		verification plasticTemperatureTest {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.safety.plasticTemperature;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::test; }
		}
		verification inspectWire {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.safety.wireTemperature;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::inspect; }
		}
		verification analyzeRelay {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.design.relayRating;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::analyze; }
		}
		verification inspectAirGap {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.design.panAirGap;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::inspect; }
		}
		verification inspectVoltage {
			subject fryer = Structure::airFryer;
			objective {
				verify Requirements::airFryerNeeds.design.fanVoltage;
			}
			metadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::inspect; }
		}
		satisfy Requirements::airFryerNeeds by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.function by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.safety by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.design by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.function.drawerTravel by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.function.panSize by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.function.dividerMoves by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.function.airUnderFood by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.function.drawerLoad by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.function.foodWithinTestedLoad by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.function.zoneTemperature by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.safety.switchRating by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.safety.fuseRating by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.safety.fuseAboveSetting by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.safety.sensorRange by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.safety.fingerGuard by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.safety.flameClass by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.safety.routineElectricalTest by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.safety.plasticTemperature by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.safety.wireTemperature by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.design.relayRating by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.design.panAirGap by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.design.fanVoltage by Structure::airFryer;
		satisfy Requirements::airFryerNeeds.safety.drawerInterlock by Structure::airFryer;
	}

	package Viewpoints {
		doc /* Who reads what. */
		private import Views::*;
		viewpoint userViewpoint {
			doc /* What the unit does for its user. */
			frame Requirements::twoDishesAtOnce;
		}
		viewpoint safetyViewpoint {
			doc /* What keeps it safe. */
			frame Requirements::safeUse;
		}
		viewpoint factoryViewpoint {
			doc /* How it is built and tested. */
			frame Requirements::repeatableBuild;
		}
		view useCases : StandardViewDefinitions::GeneralView {
			satisfy userViewpoint;
			expose UseCases::**;
		}
		view cookingScene : StandardViewDefinitions::SequenceView {
			satisfy userViewpoint;
			expose Context::CookingScene;
		}
		view twoZoneCooking : StandardViewDefinitions::ActionFlowView {
			satisfy userViewpoint;
			expose Behavior::CookInTwoZones;
		}
		view wholeChickenCooking : StandardViewDefinitions::ActionFlowView {
			satisfy userViewpoint;
			expose Behavior::CookWholeChicken;
		}
		view requirementTable : StandardViewDefinitions::GridView {
			satisfy safetyViewpoint;
			expose Requirements::airFryerNeeds;
			expose Requirements::airFryerNeeds::**;
			filter @SysML::RequirementUsage and not (@SysML::ConcernUsage);
		}
		view operatingStates : StandardViewDefinitions::StateTransitionView {
			satisfy safetyViewpoint;
			expose Behavior::CookingStates;
		}
		view airPath : StandardViewDefinitions::ActionFlowView {
			expose Behavior::CirculateHotAir;
		}
		view wholeUnit : StandardViewDefinitions::InterconnectionView {
			satisfy safetyViewpoint;
			expose Structure::AirFryer;
		}
		view housingInside : StandardViewDefinitions::InterconnectionView {
			satisfy factoryViewpoint;
			expose Structure::Housing;
		}
		view heatBoxInside : StandardViewDefinitions::InterconnectionView {
			satisfy factoryViewpoint;
			expose Structure::HeatBox;
		}
		view drawerInside : StandardViewDefinitions::InterconnectionView {
			satisfy factoryViewpoint;
			expose Structure::Drawer;
		}
		view productTree : StandardViewDefinitions::BrowserView {
			satisfy factoryViewpoint;
			expose Structure::**;
		}
		view build : StandardViewDefinitions::ActionFlowView {
			satisfy factoryViewpoint;
			expose Behavior::BuildAirFryer;
		}
		view buildHeatBox : StandardViewDefinitions::ActionFlowView {
			satisfy factoryViewpoint;
			expose Behavior::BuildHeatBox;
		}
		view buildHousing : StandardViewDefinitions::ActionFlowView {
			satisfy factoryViewpoint;
			expose Behavior::BuildHousing;
		}
		view buildDrawer : StandardViewDefinitions::ActionFlowView {
			satisfy factoryViewpoint;
			expose Behavior::BuildDrawer;
		}
		view testUnit : StandardViewDefinitions::ActionFlowView {
			satisfy factoryViewpoint;
			expose Behavior::TestUnit;
		}
	}
}
