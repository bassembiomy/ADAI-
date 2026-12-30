package com.adia.sysmlv2.form;

import com.adia.sysmlv2.model.Element;

/** The words written before the kind keyword. */
final class ModifierFields {
	private ModifierFields() {
	}

	static void read(Form form) {
		Element e = form.element;
		if (e.owner == null || Facts.isInitial(e) || Facts.isKeyword(e)) return;
		boolean typed = TypeFields.declares(e);
		if (e.isDefinition() || typed) {
			flag(form, "abstract", e.mark("abstract") != null, "Abstract",
					"Too general to exist by itself; only its specializations exist.")
					.disableUnless(e.mark("variation") == null, "A variation is always abstract.");
		}
		if (typed && !Facts.isTransition(e)) reference(form, e);
		if (typed) {
			flag(form, "derived", e.isDerived, "Derived", "Computed from other features rather than set.");
			flag(form, "constant", e.isConstant, "Constant", "Keeps its value for as long as its owner exists.");
			flag(form, "ordered", e.isOrdered, "Ordered", "Its several values have a fixed order.");
			flag(form, "nonunique", e.isNonunique, "Duplicates allowed", "The same value may appear more than once.");
		}
		if (e.isDefinition() || typed) {
			flag(form, "variation", e.isVariation, "Variation", "One of several choices, listed as its variants, is used.")
					.disableUnless(e.mark("abstract") == null, "An abstract element cannot also be a variation.");
		}
		if (typed) {
			flag(form, "variant", "variant".equals(e.role), "Variant", "One of the choices of the variation that owns it.")
					.disableUnless(e.owner.isVariation, "Only a member of a variation can be a variant.");
			// Without one of only two ends the connection is none, so the word cannot be taken away.
			boolean needed = e.isEnd && Facts.takesEnds(e.owner)
					&& e.owner.children.stream().filter(c -> c.isEnd).count() <= 2;
			Field end = flag(form, "end", e.isEnd, "End of connection", "One of the things the owning connection links.")
					.disableUnless(e.isEnd || Facts.takesEnds(e.owner), "Only a member of a connection can be one of its ends.")
					.disableUnless(!needed, "A connection needs at least two ends, and this is one of only two.");
			if (needed) end.required();
		}
		if ((e.isDefinition() || typed) && Facts.isOccurrence(e)) {
			flag(form, "individual", e.isIndividual, "Individual", "Stands for one particular thing, not a kind of thing.");
		}
		if (typed && Facts.isOccurrence(e)) {
			form.add("modifiers", "portion", "choice", e.portionKind == null ? "" : e.portionKind)
					.text("Portion", "A moment or a period of the life of an individual.")
					.choices("", "None", "snapshot", "Snapshot: one moment", "timeslice", "Time slice: a period");
		}
		if (typed && returnable(e)) {
			flag(form, "return", "return".equals(e.role), "Returned value", "The result of the calculation that owns it.")
					.disableUnless(e.role == null || "return".equals(e.role) || "variant".equals(e.role),
							"A subject, actor or other role cannot also be returned.")
					.disableUnless("return".equals(e.role) || Facts.computes(e.owner),
							"Only a calculation or a case can return a value.");
		}
		form.add("modifiers", "visibility", "choice", e.mark("visibility") == null ? "" : e.visibility)
				.text("Visibility", "Who can see it from outside its owner; nothing written means everybody.")
				.choices("", "Not stated", "public", "Public", "private", "Private", "protected", "Protected");
	}

	private static boolean returnable(Element e) {
		return switch (e.metaclass) {
			case "ReferenceUsage", "AttributeUsage", "PartUsage", "ItemUsage", "OccurrenceUsage", "EnumerationUsage" -> true;
			default -> false;
		};
	}

	private static void reference(Form form, Element e) {
		flag(form, "reference", e.isReference, "Reference only", "It only refers to something; it is not a part of its owner.")
				.disableUnless(!e.metaclass.equals("ReferenceUsage"), "A plain reference always only refers to something.")
				.disableUnless(e.role == null || "variant".equals(e.role) || "crossing".equals(e.role),
						"A subject, actor or other role is written by its role alone.");
	}

	private static Field flag(Form form, String name, boolean value, String label, String help) {
		return form.add("modifiers", name, "bool", value).text(label, help);
	}
}
