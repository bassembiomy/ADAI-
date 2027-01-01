package com.adia.sysmlv2.validate;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * For every message code of the kernel: what it means, why it matters and how to repair it. A rule may
 * give a diagnostic a more specific fix than the one here. Refused edits are explained by {@link #refusal}.
 */
public final class Advice {
	public record Entry(String code, String title, String category, String reason, String fix) {
	}

	/** Why an edit was refused, and what to do instead. */
	public record Refusal(String reason, String fix) {
	}

	private static final Map<String, Entry> ENTRIES = new LinkedHashMap<>();
	private static final Map<String, Refusal> REFUSALS = new LinkedHashMap<>();

	private static void entry(String code, String category, String title, String reason, String fix) {
		ENTRIES.put(code, new Entry(code, title, category, reason, fix));
	}

	private static void refuse(String code, String reason, String fix) {
		REFUSALS.put(code, new Refusal(reason, fix));
	}

	static {
		language();
		correctness();
		completeness();
		method();
		refusals();
	}

	private static void language() {
		entry("SYNTAX", "language", "The text does not parse",
				"The text breaks the grammar of SysML v2 at this place, so this member and what it declares are not understood.",
				"Check for a missing ';', brace or keyword just before the marked place, for example 'part def Car { attribute m : Real; }'.");
		entry("UNRESOLVED", "language", "A name cannot be found",
				"A name is used that is not declared or not visible from here, so the model does not know what it means.",
				"Check the spelling, declare the element, or make it visible with an import such as 'private import ScalarValues::*;'.");
		entry("REDEFINITION", "language", "Only inherited features can be redefined",
				"':>>' replaces a feature that the owner inherits from its type or general; this name is not inherited here.",
				"Specialize the type that declares the feature, for example 'part car : Vehicle { :>> mass = 1.0; }', or declare a new feature.");
		entry("DUPLICATE_NAME", "language", "A name is used twice",
				"Members of one namespace need different names, or a reference to the name would be ambiguous.",
				"Rename one of the two members, or merge them into one declaration.");
		entry("TYPE_KIND", "language", "A type of the wrong kind",
				"Each kind of usage can only be typed, specialized or referenced by matching kinds, such as a part by a part definition.",
				"Use a definition of the matching kind, for example 'part def Engine; part e : Engine;'.");
		entry("CONJUGATION", "language", "Only port definitions can be conjugated",
				"'~' reverses the directions of the features of a port definition and has no meaning for other types.",
				"Remove the '~', or type a port by a port definition, for example 'port p : ~FuelPort;'.");
		entry("CYCLIC_SPECIALIZATION", "language", "A definition specializes itself",
				"Following ':>' from this definition leads back to it, so no definition is more general than the others.",
				"Remove one ':>' in the cycle so that the general definition does not depend on the special one.");
		entry("MULTIPLICITY", "language", "The multiplicity is not valid",
				"A multiplicity gives how many values there may be; bounds are non-negative integers with the lower not above the upper.",
				"Write it as '[4]', '[0..1]' or '[1..*]'.");
		entry("CONNECTOR_ENDS", "language", "The connector ends are not valid",
				"A connector links at least two features, such as ports or parts.",
				"Give two or more ends that are features, for example 'connect a.out to b.in;'.");
		entry("SUBJECT_ORDER", "language", "The subject must come first",
				"The subject is the first parameter of a requirement or case, and the others follow it.",
				"Move the 'subject' member before the other parameters, actors and stakeholders.");
		entry("SUBJECT_COUNT", "language", "Only one subject is allowed",
				"A requirement or case is about one thing, which is its subject.",
				"Keep one 'subject' and express the others as parts, parameters or actors.");
		entry("RETURN_PLACEMENT", "language", "A return parameter is in the wrong place",
				"Only calculations, constraints, cases and requirements compute a result that can be returned.",
				"Move 'return' into a 'calc def' or use an 'out' parameter instead.");
		entry("COMPOSITE_FEATURE", "language", "A part must be a reference here",
				"Attributes hold values and ports are points of interaction, so neither is made of parts or items.",
				"Write 'ref part p : P;' to only refer to the part, or move the part into a part definition.");
	}

	private static void correctness() {
		entry("UNIT", "correctness", "The unit or dimension does not fit",
				"A quantity has a dimension such as mass or length, and the unit or value used here does not match it.",
				"Use a unit of the right quantity in square brackets, for example 'attribute m :> ISQ::mass = 5 [SI::kg];'.");
		entry("LIBRARY_QUANTITY_AS_VALUE", "correctness", "A library quantity is used as a value",
				"A quantity of the library, such as ISQ::power, says what kind of thing a value is; it has no value of its own, so nothing with it can be decided.",
				"Name the feature of the model that holds the value, for example 'require constraint { heater.power <= 2000 [SI::W] }'.");
		entry("NUMBER_FOR_QUANTITY", "correctness", "A plain number is used for a value with a unit",
				"A type such as Integer or Real is a number without a unit, so it cannot be compared with a value that has one.",
				"Type the attribute by the quantity of the unit, for example 'attribute p : ISQ::PowerValue = 1800 [SI::W];'.");
		entry("CONDITION_NOT_BOOLEAN", "correctness", "A condition is not true or false",
				"A constraint holds or does not hold, so its result has to be a truth value; a number or a part is neither.",
				"Compare it, for example 'require constraint { v.mass <= limit }'.");
		entry("UNIT_ERRATUM", "correctness", "A published unit factor is corrected",
				"The standard library states a wrong conversion factor for this unit, so ADIA computes with the corrected one.",
				"No change is needed; check the value if you compared it with a tool that uses the published factor.");
		entry("VALUE_OVERRIDE", "correctness", "A fixed value is overridden",
				"A value given with '=' is fixed for all specializations, so a redefinition cannot give another one.",
				"In the general definition write 'default', for example 'attribute m : Real default = 1.0;'.");
		entry("INHERITED_TWICE", "correctness", "A name is inherited twice",
				"Two generals declare features of the same name, so it is not clear which one applies.",
				"Redefine them in this definition, for example 'attribute m :>> A::m, B::m;'.");
		entry("RENAMED", "correctness", "A feature is used under an old name",
				"A redefinition gave the inherited feature a new name, and both names mean the same feature.",
				"Use the new name everywhere so that readers are not misled.");
		entry("REQUIREMENT_ID_DUPLICATE", "correctness", "A requirement id is used twice",
				"The id in '<...>' identifies a requirement in traces and reports, so it has to be unique.",
				"Give one of the requirements another id, for example 'requirement <'R2'> speed;'.");
		entry("SHADOWS_INHERITED", "correctness", "An inherited feature is declared again",
				"A new member with the name of an inherited feature is a second feature; the inherited one is unchanged.",
				"Redefine the inherited feature with ':>>', for example ':>> speed = 3.0;', or choose another name.");
		entry("TEMPERATURE_DIFFERENCE", "correctness", "A temperature difference is used as a temperature",
				"'°C' and '°F' are differences of temperature, which cannot be compared with a temperature on a scale.",
				"Use '°C_abs' or '°F_abs' for a temperature, for example '80 [°C_abs]'.");
		entry("CONNECTION_TYPES", "correctness", "Connected ports do not fit",
				"The two port types are unrelated and none of their items or signals matches, so nothing can pass between them.",
				"Type both ends with the same port definition, one side conjugated: 'port p : P;' and 'port q : ~P;'.");
		entry("CONNECTION_DIRECTION", "correctness", "Connected ports have clashing directions",
				"Between two parts one side sends what the other receives; a delegation from a whole to a part keeps the direction.",
				"Conjugate one end with '~', for example 'port q : ~Plug;', or connect to the matching port.");
		entry("FLOW_DIRECTION", "correctness", "A flow runs against the direction",
				"A flow takes items from an output to an input; this source cannot send them or this target cannot receive them.",
				"Swap the ends of the flow ('flow from a.p.i to b.q.i;') or change the direction or conjugation of the port.");
		entry("BINDING_TYPES", "correctness", "Bound values cannot be equal",
				"A binding says the two ends are always the same value, but their types, such as text and number, have no common value.",
				"Bind features of compatible types, or convert the value with a calculation.");
		entry("SATISFY_DEFINITION", "correctness", "A definition cannot satisfy a requirement",
				"Satisfaction is claimed about an actual thing, a usage; a definition only describes a kind of thing.",
				"Declare a usage and name it: 'part car : Car; satisfy r by car;'.");
		entry("TRANSITION_CONFLICT", "correctness", "Two transitions compete",
				"Two transitions leave one state on the same event without guards that tell them apart, so either one could be taken.",
				"Add guards that exclude each other, for example 'if x > 1' and 'if x <= 1', or use different events.");
	}

	private static void completeness() {
		entry("REQUIREMENT_ID_MISSING", "completeness", "A requirement has no id",
				"Without an id a requirement is hard to refer to in reviews, traces and reports.",
				"Put the id before the name, for example 'requirement <'R1'> maxMass { ... }'.");
		entry("REQUIREMENT_TEXT_MISSING", "completeness", "A requirement has no text",
				"People read the text of a requirement to know what is demanded.",
				"Add it as documentation: 'doc /* The car shall ... */'.");
		entry("REQUIREMENT_SHALL", "completeness", "A requirement text has no shall statement",
				"A 'shall' sentence states an obligation and separates requirements from explanations.",
				"Rewrite the text as an obligation, for example 'The car shall stop within 40 m.'.");
		entry("REQUIREMENT_UNSATISFIED", "completeness", "A requirement is not satisfied",
				"Nothing in the model claims to fulfil this requirement yet.",
				"Say which part satisfies it: 'satisfy r by car;'.");
		entry("REQUIREMENT_UNVERIFIED", "completeness", "A requirement is not verified",
				"No verification case checks this requirement, so it cannot be shown to hold.",
				"Add 'verification def T { subject v : V; objective { verify r; } }'.");
		entry("DESIGN_SOURCE", "correctness", "A design link does not say where the design is",
				"Without the tool and the file no value can be read, so requirements on it stay undetermined.",
				"Give both: '@DesignSource { toolName = \"SolidWorks\"; uri = \"file:///C:/cad/car.SLDASM\"; }'.");
		entry("DESIGN_VALUE", "correctness", "A design value link is not complete",
				"The attribute cannot be read from the design, and a value written in the model is not used for it.",
				"Put it on an attribute of a part with a '@DesignSource' and say what it is called there: "
						+ "'@DesignValue { name = \"Mass\"; }'.");
		entry("DESIGN_VALUE_TYPED", "correctness", "A value from the design is also written in the model",
				"The design is the only source of this value: what is written here is not used.",
				"Remove the written value, or set 'direction = DesignDirection::toDesign' to give it to the design.");
		entry("TOOL_VARIABLE_UNUSED", "completeness", "A tool result is not used",
				"A value delivered by an external tool decides nothing unless a requirement of the case names it.",
				"Use it in the objective, for example 'verify r { :>> speed = measured; }'.");
		entry("PART_UNTYPED", "completeness", "A part has no type",
				"Without a definition the part has no features, ports or meaning that can be shared or checked.",
				"Type it, for example 'part def Wheel; part wheel : Wheel;'.");
		entry("ATTRIBUTE_UNTYPED", "completeness", "An attribute has no type and no value",
				"The model does not know what kind of value this attribute holds.",
				"Give a type ('attribute mass : ScalarValues::Real;') or a value ('attribute limit = 5.0;').");
		entry("PORT_UNTYPED", "completeness", "A port has no type",
				"An untyped port does not say what can pass through it, so connections cannot be checked.",
				"Define a port and use it: 'port def FuelPort { out item fuel : Fuel; } port p : FuelPort;'.");
		entry("PORT_UNCONNECTED", "completeness", "A port is not connected",
				"The surrounding structure is wired, but nothing is connected to this port of one of its parts.",
				"Connect it, for example 'connect a.out to b.in;', or remove the part or port if it is not needed.");
		entry("NAMELESS", "completeness", "An element has no name",
				"An element without a name cannot be referred to, traced or recognised on a diagram.",
				"Give it a name, for example 'part wheel : Wheel;'.");
		entry("DEFINITION_UNUSED", "completeness", "A definition is not used",
				"Nothing is typed or specialized by it, so it does not appear in the system that the model describes.",
				"Use it, for example 'part a : A;', or delete it if it is left over. Library packages and abstract definitions are exempt.");
		entry("STATE_NO_INITIAL", "completeness", "A state machine has no start",
				"Nothing says which state is active when the state machine is entered.",
				"Name the first state with 'entry; then idle;' inside the state body.");
		entry("STATE_UNREACHABLE", "completeness", "A state can never be entered",
				"No path from the start leads to this state, so its behaviour never happens.",
				"Add a transition into it, for example 'transition t first idle accept Go then run;', or delete it.");
		entry("STATE_DEAD_END", "completeness", "A state cannot be left",
				"Once entered, this state is never left, which is rarely meant unless it is a final state.",
				"Add a transition out of it, or end the machine with 'transition first s accept Stop then done;'.");
		entry("DECISION_GUARD", "completeness", "A decision branch has no guard",
				"A decision chooses between branches by their conditions; a branch without one makes the choice unclear.",
				"Guard the branches: 'decide d; if x > 1 then b; else c;'.");
		entry("ACTION_UNREACHABLE", "completeness", "An action has no incoming succession",
				"The other actions are ordered with successions, but nothing leads to this one.",
				"Order it, for example 'first b then c;', or delete it.");
		entry("CASE_NO_SUBJECT", "completeness", "A case has no subject",
				"A case has to say what is analysed, verified or used.",
				"Add 'subject s : Vehicle;' as the first member.");
		entry("VERIFICATION_NO_REQUIREMENT", "completeness", "A verification checks no requirement",
				"A verification case is there to show that requirements hold.",
				"Name them in the objective: 'objective { verify r; }'.");
		entry("REQUIREMENT_NO_SUBJECT", "completeness", "A requirement has no subject",
				"A requirement should say what it constrains, so that it can be checked against that thing.",
				"Add 'subject v : Vehicle;' as the first member.");
		entry("REQUIREMENT_NOT_TESTABLE", "completeness", "A requirement has no checkable condition",
				"Text alone cannot be evaluated by the model, so the requirement cannot be decided by the tool.",
				"Add a condition, for example 'require constraint { v.mass <= 2000.0 }', or a verification case.");
	}

	private static void method() {
		entry("METHOD_NO_USE_CASE", "method", "There are no use cases",
				"The MagicGrid method describes what users want to do with the system as use cases in the problem domain.",
				"Add one, for example 'use case def Travel { subject c : Car; actor d : Driver; }'.");
		entry("METHOD_NO_CONTEXT", "method", "There is no system context",
				"The method shows the system together with its users and neighbouring systems in a context.",
				"Define a context holding both: 'part context { part driver : Driver; part car : Car; }'.");
		entry("METHOD_NO_MEASURE", "method", "There is no measure of effectiveness",
				"The method expects measurable goals that say how good a solution is.",
				"Add an analysis case that returns the measure, or mark an attribute with a measure of effectiveness.");
		entry("METHOD_FUNCTION_NOT_ALLOCATED", "method", "A function is not allocated",
				"Every function of the logical and physical design has to be carried out by some part.",
				"Let a part perform it, 'perform action drive : Drive;', or write 'allocate Drive to Car;'.");
		entry("METHOD_REQUIREMENT_NOT_DERIVED", "method", "A requirement is not traced to a need",
				"System requirements are derived from stakeholder needs, so that nothing is built without a reason.",
				"Trace it to a need: 'dependency from speed to Needs::fast;'.");
		entry("METHOD_USE_CASE_NO_ACTOR", "method", "A use case has no actor",
				"A use case shows an interaction between the system and someone or something outside it.",
				"Add one, for example 'actor driver : Driver;'.");
	}

	private static void refusals() {
		refuse("ILLEGAL_OWNER", "The grammar and the meaning of SysML v2 allow this kind of element only inside certain owners.",
				"Select an owner of an allowed kind, such as a package or a definition of the matching kind, and try again.");
		refuse("NAME_CONFLICT", "The change would give two members the same name or make a reference mean something else.",
				"Choose another name, or first rename or move the element that already uses it.");
		refuse("HAS_REFERENCES", "Removing this element would leave references that point at nothing.",
				"Change or delete the referring elements listed in the error first, or delete with 'force'.");
		refuse("UNRESOLVED", "A chosen element cannot be named from the place where it would be written.",
				"Choose an element that is public and visible there, or add an import of its package first.");
		refuse("UNKNOWN_ELEMENT", "The element named by the request is not in this model, or it is a library element that is read-only.",
				"Refresh the model and pick a user element; to change a library element, specialize it in your own package.");
		refuse("INVALID_EDIT", "The requested change cannot be written to the model text without breaking it or changing other things.",
				"Check the values in the Properties panel, or right-click the element in the model tree for what can be done with it.");
		refuse("INVALID_MODEL", "The change would bring an error into the model that it did not have before.",
				"Give a value that fits the element, or first change what the message names.");
		refuse("SYNTAX", "The text produced by the edit would not be valid SysML v2, so nothing was changed.",
				"Check the names and expressions you entered, for example '1.0 + 2' or 'x > 1'.");
		refuse("BAD_REQUEST", "The request is not in the form the kernel expects, so it cannot be carried out.",
				"Send the operation with the documented fields, for example {\"type\":\"rename\",\"id\":\"...\",\"name\":\"...\"}.");
		refuse("LIBRARY_READ_ONLY", "The files below '@libraries/' are the copy of a used library, which every model that uses it shares.",
				"Specialize or redefine the element in your own package, or change the library where it is kept and update it in this model.");
		refuse("NOT_A_PACKAGE", "A library is made of one named package and everything in it.",
				"Select a named package of your model and take that out as a library.");
		refuse("LIBRARY_INCOMPLETE", "The package cannot be written as a text of its own that means the same as in the model.",
				"Move what it depends on into the package, or name the elements it uses by their full qualified name, and try again.");
		refuse("TOO_COMPLEX", "The model is nested more deeply than the kernel can follow.",
				"Move deeply nested members into separate definitions and use them as types.");
	}

	public static Entry of(String code) {
		return ENTRIES.get(code);
	}

	public static Refusal refusal(String code) {
		return REFUSALS.get(code);
	}

	public static List<Entry> entries() {
		return new ArrayList<>(ENTRIES.values());
	}

	private Advice() {
	}
}
