library package <AFL> AirFryerLibrary {
	doc /* Reusable definitions of the air fryer: materials, items, ports, joints and marks. Values come from the 3D design. */
	private import ScalarValues::*;
	public import ISQ::*;
	public import SI::*;

	enum def FlameClass {
		enum notStated;
		enum v0;
	}
	enum def Process {
		enum injectionMoulding;
		enum insertMoulding;
		enum laserAndBend;
		enum laserAndStamp;
		enum laserBendWeld;
		enum stamping;
		enum deepDrawing;
		enum moulding;
		enum bought;
	}
	enum def Basis {
		enum stated;
		enum calculated;
		enum assumed;
	}

	metadata def Source {
		doc /* Where a statement comes from: written in the 3D design, calculated from its values, or assumed for this model. */
		attribute basis : Basis;
		attribute place : String;
	}

	attribute def Material {
		attribute name : String;
		attribute density : MassDensityValue;
		attribute flameClass : FlameClass default = FlameClass::notStated;
	}
	package Materials {
		doc /* The materials of the made parts. */
		attribute pcAbsV0 : Material {
			attribute redefines name = "PC/ABS FR V-0";
			attribute redefines density = 1190.0 [kg/m^3];
			attribute redefines flameClass = FlameClass::v0;
		}
		attribute pbtGf30 : Material {
			attribute redefines name = "PBT GF30";
			attribute redefines density = 1530.0 [kg/m^3];
		}
		attribute ppsGf40 : Material {
			attribute redefines name = "PPS GF40";
			attribute redefines density = 1660.0 [kg/m^3];
		}
		attribute polycarbonate : Material {
			attribute redefines name = "PC, hard coated";
			attribute redefines density = 1200.0 [kg/m^3];
		}
		attribute aluminizedSteel : Material {
			attribute redefines name = "DX53D+AS120 aluminized steel";
			attribute redefines density = 7850.0 [kg/m^3];
		}
		attribute dc01 : Material {
			attribute redefines name = "DC01 steel";
			attribute redefines density = 7850.0 [kg/m^3];
		}
		attribute dc01Zinc : Material {
			attribute redefines name = "DC01 steel, zinc coated";
			attribute redefines density = 7850.0 [kg/m^3];
		}
		attribute dc04 : Material {
			attribute redefines name = "DC04 steel";
			attribute redefines density = 7850.0 [kg/m^3];
		}
		attribute s355Zinc : Material {
			attribute redefines name = "S355 steel, zinc coated";
			attribute redefines density = 7850.0 [kg/m^3];
		}
		attribute stainless304 : Material {
			attribute redefines name = "304 stainless";
		}
		attribute aluminium5052 : Material {
			attribute redefines name = "Aluminium 5052";
			attribute redefines density = 2680.0 [kg/m^3];
		}
		attribute silicone60 : Material {
			attribute redefines name = "Silicone 60A";
			attribute redefines density = 1150.0 [kg/m^3];
		}
		attribute foodSilicone70 : Material {
			attribute redefines name = "Food-grade silicone 70A";
			attribute redefines density = 1200.0 [kg/m^3];
		}
	}

	item def ElectricPower;
	item def HotAir;
	item def Food {
		attribute mass : MassValue;
	}
	item def TemperatureReading {
		attribute temperature : CelsiusTemperatureValue;
	}
	item def CloseDrawer;
	item def OpenDrawer;
	item def PressStart;
	item def Beep;

	port def PowerPort {
		doc /* Gives electric power. A consumer has the conjugated port. */
		out item power : ElectricPower;
		attribute voltage : ElectricPotentialValue;
	}
	port def SensorPort {
		out item reading : TemperatureReading;
	}
	port def CommandPort {
		out heatersOn : Boolean;
		out fansOn : Boolean;
	}

	interface def PowerLink {
		end port source : PowerPort;
		end port load : ~PowerPort;
	}
	interface def SensorLink {
		end port sensor : SensorPort;
		end port reader : ~SensorPort;
	}
	interface def CommandLink {
		end port sender : CommandPort;
		end port receiver : ~CommandPort;
	}

	connection def ScrewedJoint {
		end part screwed;
		end part carrier;
		attribute screws : Integer;
	}
	connection def WeldedJoint {
		end part welded;
		end part carrier;
	}
	connection def GluedJoint {
		end part glued;
		end part carrier;
	}
	connection def PressedJoint {
		end part pressed;
		end part carrier;
	}
	connection def RestingJoint {
		end part resting;
		end part carrier;
	}
	connection def SlidingJoint {
		end part slider;
		end part rail;
		attribute travel : LengthValue;
	}
}
