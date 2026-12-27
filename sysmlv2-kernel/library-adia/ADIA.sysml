standard library package ADIA {
	doc /* ADIA additions for what the OMG libraries lack: measures, stop time, the native state machine link and the design link. */

	private import ScalarValues::*;

	enum def MeasureKind { final; max; min; mean; rms; }

	metadata def Measure {
		attribute kind : MeasureKind;
		attribute startTime : Real;
		attribute stopTime : Real;
	}

	metadata def NativeStateMachine {
		attribute id : String;
	}

	enum def DesignDirection { fromDesign; toDesign; }

	metadata def DesignSource {
		doc /* Where the design of a part is kept, and the tool that reads it. */
		attribute toolName : String;
		attribute uri : String;
		attribute configuration : String;
	}

	metadata def DesignValue {
		doc /* An attribute whose value the design gives (fromDesign) or is given to the design (toDesign). */
		attribute name : String;
		attribute direction : DesignDirection;
		attribute unit : String;
	}
}
