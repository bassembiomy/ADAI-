package com.adia.sysmlv2.form;

import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.validate.AllowedTypes;

/** What a feature is: its types, what it specializes and refines, how many there are and its value. */
final class TypeFields {
	private static final List<String> DEFINITIONS = List.of("AttributeDefinition", "EnumerationDefinition",
			"OccurrenceDefinition", "ItemDefinition", "PartDefinition", "PortDefinition", "ConnectionDefinition",
			"InterfaceDefinition", "AllocationDefinition", "FlowDefinition", "ActionDefinition", "StateDefinition",
			"CalculationDefinition", "ConstraintDefinition", "RequirementDefinition", "ConcernDefinition",
			"CaseDefinition", "AnalysisCaseDefinition", "VerificationCaseDefinition", "UseCaseDefinition",
			"ViewDefinition", "ViewpointDefinition", "RenderingDefinition", "MetadataDefinition");

	private TypeFields() {
	}

	/** Usages that take a type and a value the way a part does. */
	static boolean declares(Element e) {
		return e.isFeature() && !Facts.isTransition(e) && !Facts.isNode(e) && !Facts.isMetadata(e) && !Facts.isInitial(e);
	}

	private static boolean hasValue(Element e) {
		if (!declares(e) || Facts.isSuccession(e) || Facts.isBinding(e)) return false;
		return !e.metaclass.endsWith("ActionUsage") || e.metaclass.equals("ActionUsage")
				|| e.metaclass.equals("PerformActionUsage");
	}

	static void definition(Form form) {
		Element e = form.element;
		if (declares(e) || Facts.isMetadata(e)) typedBy(form, e);
		if (e.isDefinition() || declares(e)) {
			form.add("definition", "specializes", "references", Form.refs(e.specializes))
					.text(e.isDefinition() ? "Specializes" : "Subsets", e.isDefinition()
							? "The more general definitions this one builds on; it has all they have."
							: "The usages whose values include the values of this one.")
					.refers(List.of(e.metaclass)).count(0, null);
		}
		if (declares(e)) amount(form, e);
		if (hasValue(e)) value(form, e);
		if (declares(e)) direction(form, e);
	}

	private static void typedBy(Form form, Element e) {
		Set<String> allowed = AllowedTypes.of(e.metaclass);
		List<String> metaclasses = allowed == null ? DEFINITIONS : allowed.stream().sorted().toList();
		Field field = form.add("definition", "typedBy", "references", Form.refs(e.types))
				.text("Defined by", "The definition that says what it is and what it has.")
				.refers(metaclasses).count(0, null);
		if (e.metaclass.equals("PortUsage")) field.conjugable();
		if (Facts.isMetadata(e)) {
			field.count(0, 1).required();
			Set<List<String>> stated = Choices.needed(form.workspace, e);
			field.disableUnless(form.draft || stated.isEmpty() || form.workspace.elements.stream()
					.anyMatch(d -> d.metaclass.equals("MetadataDefinition") && e.types.stream().noneMatch(t -> t.target == d)
							&& Choices.declares(form.workspace, d, stated)),
					"The values written in it belong to this definition; clear them first to choose another.");
		} else field.ask();
	}

	private static void amount(Form form, Element e) {
		Field multiplicity = form.add("definition", "multiplicity", "multiplicity",
				e.multiplicity == null ? "" : e.multiplicity.text)
				.text("How many", "The number there can be, such as 4, 0..1 or 1..* for one or more.");
		if (e.metaclass.equals("PartUsage") || e.metaclass.equals("ItemUsage") || e.metaclass.equals("PortUsage")) {
			multiplicity.ask();
		}
	}

	private static void value(Form form, Element e) {
		Field value = form.add("definition", "value", "expression", e.value == null ? "" : e.value.text)
				.text("Value", "What it equals, as a number with a unit, a name or a calculation.")
				.set("expects", "any");
		if (e.metaclass.equals("AttributeUsage")) value.ask();
		Field kind = form.add("definition", "valueKind", "choice", e.value == null ? "" : kindOf(e.value))
				.text("Value kind", "Whether the value always holds, only starts it or may be overridden.");
		if (e.value == null) {
			kind.choices("", "No value", "=", "Always equal to", ":=", "Starts as", "default",
					"Default, may be overridden", "default :=", "Default start value");
		} else {
			kind.choices("=", "Always equal to", ":=", "Starts as", "default", "Default, may be overridden",
					"default :=", "Default start value");
		}
		kind.disableUnless(e.value != null, "Give a value first; this says how the value is meant.");
	}

	/** 'default =' means the same as 'default' alone. */
	private static String kindOf(Element.FeatureValue value) {
		if (!value.isDefault) return value.operator;
		return ":=".equals(value.operator) ? "default :=" : "default";
	}

	private static void direction(Form form, Element e) {
		if (Facts.isConnector(e) || e.metaclass.equals("SatisfyRequirementUsage")) return;
		form.add("definition", "direction", "choice", e.mark("direction") == null ? "" : e.direction)
				.text("Direction", "Whether it comes into its owner, goes out of it or both.")
				.choices("", "None", "in", "In", "out", "Out", "inout", "In and out")
				.disableUnless(!"subject".equals(e.role), "A subject is always an input of its owner.")
				.disableUnless(!"return".equals(e.role), "A returned value is always an output.");
	}

	/** Redefinition, reference subsetting and crossing, which are needed less often. */
	static void relations(Form form) {
		Element e = form.element;
		if (!declares(e)) {
			if (Facts.isNode(e)) redefines(form, e);
			return;
		}
		redefines(form, e);
		if (!referencing(e)) references(form, e, "relations");
		form.add("relations", "crosses", "references", Form.refs(e.crosses))
				.text("Crosses", "The feature at the other end that this end of a connection goes across to.")
				.refers(List.of(e.metaclass)).count(0, 1)
				.disableUnless(e.isEnd, "Only an end of a connection can cross another feature.");
		if (!Facts.isConnector(e)) {
			Element crossing = e.children.stream().filter(c -> "crossing".equals(c.role)).findFirst().orElse(null);
			form.add("relations", "crossMultiplicity", "multiplicity",
					crossing == null || crossing.multiplicity == null ? "" : crossing.multiplicity.text)
					.text("Links per end", "How many links each thing at the other end takes part in.")
					.disableUnless(e.isEnd, "Only an end of a connection has a number of links.");
		}
		if (!e.chains.isEmpty()) {
			form.add("relations", "chains", "references", Form.refs(e.chains))
					.text("Chains", "The chain of features it stands for. It is changed in the text.")
					.refers(List.of(e.metaclass)).count(0, null)
					.disable("Only the text can change this clause of KerML.");
		}
	}

	private static void redefines(Form form, Element e) {
		form.add("relations", "redefines", "references", Form.refs(e.redefines))
				.text("Redefines", "An inherited feature that this one takes the place of.")
				.refers(List.of(e.metaclass)).count(0, null);
	}

	/** Kinds whose reference to an existing feature says what they are about. */
	static boolean referencing(Element e) {
		return switch (e.metaclass) {
			case "PerformActionUsage", "ExhibitStateUsage", "IncludeUseCaseUsage", "EventOccurrenceUsage",
					"AssertConstraintUsage", "SatisfyRequirementUsage" -> true;
			default -> "frame".equals(e.role) || "verify".equals(e.role) || "render".equals(e.role)
					|| "require".equals(e.role) || "assume".equals(e.role)
					|| "variant".equals(e.role) && e.declaredName == null
					&& (!e.references.isEmpty() || e.mark("variant-ref") != null);
		};
	}

	private static boolean standsFor(Element e) {
		return switch (e.metaclass) {
			case "PerformActionUsage", "ExhibitStateUsage", "IncludeUseCaseUsage", "SatisfyRequirementUsage",
					"EventOccurrenceUsage" -> true;
			default -> "verify".equals(e.role) || "frame".equals(e.role) || "render".equals(e.role);
		};
	}

	static void references(Form form, Element e, String section) {
		Field field = form.add(section, "references", "references", Form.refs(e.references))
				.text("Refers to", "An existing feature that this one stands for.")
				.refers(List.of(referred(e))).count(0, 1);
		if (section.equals("general")) field.ask();
		// Without a name or a definition, one that stands for another has nothing to say but what that is.
		if (e.declaredName == null && e.types.isEmpty() && standsFor(e)) field.required();
		// A variant without a name is nothing but the reference it makes.
		if (e.mark("variant-ref") != null || "variant".equals(e.role) && e.declaredName == null
				&& e.metaclass.equals("ReferenceUsage")) field.required();
	}

	private static String referred(Element e) {
		// A variant is a usage of the sort its variation is.
		if ("variant".equals(e.role)) return e.owner.metaclass.replace("Definition", "Usage");
		return switch (e.metaclass) {
			case "PerformActionUsage" -> "ActionUsage";
			case "ExhibitStateUsage" -> "StateUsage";
			case "IncludeUseCaseUsage" -> "UseCaseUsage";
			case "SatisfyRequirementUsage" -> "RequirementUsage";
			case "AssertConstraintUsage" -> "ConstraintUsage";
			case "EventOccurrenceUsage" -> "OccurrenceUsage";
			default -> e.metaclass;
		};
	}
}
