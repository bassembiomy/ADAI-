package com.adia.sysmlv2.form;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;

import com.adia.sysmlv2.model.Element;

/** What an element owns, one section per group; the members themselves are changed in their own forms. */
final class MemberFields {
	private MemberFields() {
	}

	static void read(Form form) {
		Element e = form.element;
		if (form.draft) return;
		boolean requirement = e.metaclass.startsWith("Requirement") || e.metaclass.startsWith("Concern")
				|| e.metaclass.startsWith("Viewpoint");
		boolean computes = Facts.isCalculation(e) && !e.metaclass.equals("AssertConstraintUsage");
		if (Facts.isCase(e) || requirement) {
			group(form, "subject", "Subject", "Who or what it is about.", role("subject"), true, "subject");
			group(form, "actors", "Actors", "Who or what takes part from outside.", role("actor"), false, "actor");
			group(form, "attributes", "Attributes", "The values it speaks of.",
					c -> c.role == null && c.metaclass.equals("AttributeUsage"), false, "attribute");
		}
		if (requirement) {
			group(form, "stakeholders", "Stakeholders", "Who has an interest in it.", role("stakeholder"), false,
					"stakeholder");
			group(form, "assumes", "Assumes", "Conditions that are taken for granted.", role("assume"), true,
					"assume-constraint");
			group(form, "requires", "Requires", "Conditions that have to be met.", role("require"), true,
					"require-constraint");
			group(form, "frames", "Frames", "Concerns this addresses.", role("frame"), false, "frame");
		}
		if (Facts.isCase(e)) {
			group(form, "objective", "Objective", "What the case is meant to find out.", role("objective"), true,
					"objective");
		}
		if (e.metaclass.startsWith("VerificationCase") || "objective".equals(e.role)) verifies(form, e);
		if (Facts.isAction(e) || computes || e.metaclass.startsWith("Constraint")) {
			boolean calculation = e.metaclass.startsWith("Calculation") || Facts.isCase(e);
			group(form, "parameters", "Parameters", "What goes in and comes out.",
					c -> c.direction != null && c.role == null || "return".equals(c.role) && calculation, true,
					calculation ? new String[] { "input", "output", "return" } : new String[] { "input", "output" });
		}
		if (e.metaclass.equals("EnumerationDefinition")) {
			group(form, "values", "Values", "The values the list offers.", c -> c.metaclass.equals("EnumerationUsage"),
					true, "enum");
		}
		if (e.isVariation) {
			group(form, "variants", "Variants", "The choices of this variation.", role("variant"), true, "variant-ref");
		}
		if (Facts.isView(e)) {
			group(form, "exposes", "Shows", "What the view shows.", c -> c.metaclass.endsWith("Expose"), true, "expose",
					"membership-expose");
			group(form, "renders", "Drawn as", "How the view is drawn.", role("render"), false, "render");
		}
		if (Facts.isView(e) || Facts.isPackage(e)) {
			group(form, "conditions", "Filters", "Conditions that restrict what is taken.", Facts::isFilter, false,
					"filter");
		}
		if (!Facts.isNote(e) && !e.isImport() && !Facts.isInitial(e) && !Facts.isKeyword(e) && !Facts.isFilter(e)
				&& !Facts.isAlias(e)) {
			if (e.isDefinition() || e.isFeature() || Facts.isPackage(e) || e.metaclass.equals("Dependency")) keywords(form, e);
			members(form, "metadata", "Metadata", "Extra information about it.",
					c -> Facts.isMetadata(c) && !Facts.isKeyword(c) && PartOf.of(c) == null, "metadata");
			members(form, "comments", "Comments", "Notes and other representations.",
					c -> Facts.isNote(c) && PartOf.of(c) == null, "comment", "doc", "rep");
		}
	}

	private static Predicate<Element> role(String role) {
		return c -> role.equals(c.role);
	}

	private static void verifies(Form form, Element e) {
		List<Object> members = new ArrayList<>();
		List<Element> holders = new ArrayList<>(List.of(e));
		e.children.stream().filter(role("objective")).forEach(holders::add);
		for (Element holder : holders) {
			holder.children.stream().filter(role("verify")).forEach(c -> members.add(member(c)));
		}
		form.members("verifies", "Verifies", true, members)
				.text("Verifies", "The requirements this checks.").set("add", List.of("verify"));
	}

	private static List<Object> mine(Element owner, Predicate<Element> mine) {
		return new ArrayList<>(owner.children.stream().filter(mine).map(MemberFields::member).toList());
	}

	private static void group(Form form, String name, String title, String help, Predicate<Element> mine,
			boolean usual, String... add) {
		List<Object> members = mine(form.element, mine);
		form.members(name, title, usual || !members.isEmpty(), members).text(title, help).set("add", List.of(add));
	}

	/** A group of the folded section of metadata and notes. */
	private static void members(Form form, String name, String title, String help, Predicate<Element> mine,
			String... add) {
		form.add("metadata", name, "members", mine(form.element, mine)).text(title, help).set("add", List.of(add));
	}

	private static void keywords(Form form, Element e) {
		List<Object> keywords = new ArrayList<>();
		for (Element child : e.children) {
			if (Facts.isKeyword(child) && !child.types.isEmpty()) keywords.add(Form.ref(child.types.get(0)));
		}
		form.add("metadata", "keywords", "references", keywords)
				.text("Keywords", "Your own keywords, written as #Name before it.")
				.refers(List.of("MetadataDefinition")).count(0, null);
	}

	/** The row of one member: its id, what to call it and the one field that is edited in place. */
	private static Map<String, Object> member(Element e) {
		String label = e.name != null ? e.name : e.expression != null ? ImportFields.expression(e, e.expression)
				: !e.types.isEmpty() ? e.types.get(0).text
				: !e.references.isEmpty() ? e.references.get(0).text : Words.label(e, Words.kind(e));
		Map<String, Object> out = Json.object("id", e.id, "label", label);
		Map<String, Object> quick = null;
		if (e.expression != null && !Facts.isFilter(e)) {
			quick = Json.object("field", "expression", "kind", "expression", "value",
					ImportFields.expression(e, e.expression), "expects", "boolean");
		} else if (e.metaclass.equals("EnumerationUsage") && e.value != null) {
			quick = Json.object("field", "value", "kind", "expression", "value", e.value.text, "expects", "any");
		} else if (e.direction != null || "actor".equals(e.role) || "stakeholder".equals(e.role)
				|| "subject".equals(e.role)) {
			quick = Json.object("field", "typedBy", "kind", "references", "value", Form.refs(e.types));
		}
		if (quick != null) out.put("quick", quick);
		return out;
	}
}
