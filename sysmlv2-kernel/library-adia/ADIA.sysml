standard library package ADIA {
	doc /* ADIA additions for what the OMG libraries lack: measures, stop time and the native state machine link. */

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
}
