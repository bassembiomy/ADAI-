package KernelForms {
	doc /* The kinds that exist only in KerML, the language below SysML. */
	private import ScalarValues::*;
	private import Base::*;
	private import Occurrences::*;
	private import Performances::*;
	type Thing specializes Anything;
	classifier Mark;
	datatype Level;
	class Job;
	struct Box {
		feature width : Real;
		feature height : Real;
		inv positive { width > 0.0 }
		bool square { width == height }
		binding same of width = height;
	}
	assoc Link;
	assoc struct Joint;
	behavior Work {
		step prepare;
		step run;
		succession order first prepare then run;
	}
	function Area {
		in w : Real;
		in h : Real;
		return a : Real = w * h;
	}
	predicate IsWide {
		in w : Real;
		w > 10.0
	}
	interaction Talk;
	metaclass Tag;
	struct Pair {
		feature left : Box;
		feature right : Box;
		connector side from left to right;
		expr size { 2.0 }
		flow move from left.width to right.width;
	}
}
