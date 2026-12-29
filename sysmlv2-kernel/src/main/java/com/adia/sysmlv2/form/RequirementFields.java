package com.adia.sysmlv2.form;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.model.Annotations;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;

/** Results, satisfaction, risk and verification method, and the values written in metadata. */
final class RequirementFields {
	private RequirementFields() {
	}

	static void read(Form form) {
		Element e = form.element;
		if (TypeFields.referencing(e)) TypeFields.references(form, e, "general");
		if (e.metaclass.equals("SatisfyRequirementUsage")) {
			List<Object> by = new ArrayList<>();
			for (Element.End end : e.ends) {
				if (end.role.equals("by") && end.ref != null) by.add(Form.ref(end.ref));
			}
			form.add("general", "by", "references", by).text("Satisfied by", "What meets the requirement.")
					.refers(List.of("PartUsage", "ItemUsage", "ActionUsage", "ReferenceUsage")).count(0, 1).ask();
		}
		if (e.metaclass.equals("SatisfyRequirementUsage") || e.metaclass.equals("AssertConstraintUsage")) {
			form.add("general", "negated", "bool", e.isNegated)
					.text("Not", "States that it is not the case, instead of that it is.");
		}
		if (Facts.isCalculation(e) && !e.metaclass.equals("IncludeUseCaseUsage")) result(form, e);
		if (form.draft && (e.metaclass.equals("RequirementUsage") || e.metaclass.equals("RequirementDefinition"))) {
			form.add("general", "expression", "expression", "")
					.text("Condition", "The condition a design has to meet.").set("expects", "boolean").ask();
		}
		if (Facts.hasRisk(e)) {
			level(form, e, "risk", "Risk", "totalRisk", "How likely and how bad a failure to meet it is.", "Risk",
					"", "Not stated", "low", "Low", "medium", "Medium", "high", "High");
			level(form, e, "verificationMethod", "Verification method", "kind", "How it is checked that it is met.",
					"VerificationMethod", "", "Not stated", "inspect", "Inspection", "analyze", "Analysis", "demo",
					"Demonstration", "test", "Test");
		}
		if (Facts.isMetadata(e)) {
			form.add("general", "about", "references", Form.refs(e.about))
					.text("About", "The elements this information is about. Empty means the element that owns it.")
					.refers(List.of("Element")).count(0, null);
			features(form, e);
		}
	}

	private static void result(Form form, Element e) {
		boolean yes = e.metaclass.startsWith("Constraint") || e.metaclass.equals("AssertConstraintUsage");
		Field field = form.add("general", "expression", "expression", ImportFields.expression(e, e.expression))
				.text(yes ? "Condition" : "Result", yes ? "What has to be true." : "The calculation of the result.")
				.set("expects", yes ? "boolean" : "any");
		if (yes) field.ask();
	}

	private static void level(Form form, Element e, String name, String label, String feature, String help, String type,
			String... choices) {
		Element metadata = Facts.statement(e, type);
		Object value = metadata == null ? null : Annotations.of(metadata).get(feature);
		form.add("general", name, "choice", value == null ? "" : value.toString()).text(label, help).choices(choices);
	}

	/* ---- metadata values ---- */

	private static void features(Form form, Element usage) {
		if (usage.types.isEmpty()) return;
		Element definition = usage.types.get(0).target;
		if (definition == null) return;
		Set<String> seen = new HashSet<>();
		for (Element feature : declared(definition, new HashSet<>())) {
			if (seen.add(feature.name)) feature(form, usage, feature);
		}
	}

	/** The features of a metadata definition and of those it specializes. */
	private static List<Element> declared(Element definition, Set<Element> visited) {
		List<Element> found = new ArrayList<>();
		if (visited.size() > 40 || !visited.add(definition)) return found;
		for (Element child : definition.children) {
			if (child.isFeature() && child.name != null && !Facts.isMetadata(child)) found.add(child);
		}
		for (Ref general : definition.specializes) {
			if (general.target != null) found.addAll(declared(general.target, visited));
		}
		return found;
	}

	private static void feature(Form form, Element usage, Element feature) {
		Element stated = usage.children.stream().filter(c -> feature.name.equals(c.name) && c.value != null).findFirst()
				.orElse(null);
		Expr x = stated == null ? null : stated.value.expr;
		Element type = typeOf(feature, 0);
		String name = "feature:" + feature.name;
		String help = "The value of '" + feature.name + "' that this metadata states.";
		String typeName = type == null || type.name == null ? "" : type.name;
		if (typeName.equals("Boolean")) {
			boolean value = x != null && Boolean.TRUE.equals(x.value);
			form.add("general", name, "bool", value).text(feature.name, help);
		} else if (type != null && type.metaclass.equals("EnumerationDefinition")) {
			String value = x != null && x.kind == Expr.Kind.NAME ? x.ref.simpleName() : "";
			List<String> choices = new ArrayList<>(List.of("", "Not stated"));
			for (Element literal : type.children) {
				if (literal.metaclass.equals("EnumerationUsage") && literal.name != null) {
					choices.add(literal.name);
					choices.add(literal.name);
				}
			}
			form.add("general", name, "choice", value).text(feature.name, help).choices(choices.toArray(String[]::new));
		} else if (typeName.equals("String") && (x == null || x.value instanceof String)) {
			form.add("general", name, "text", x == null ? "" : (String) x.value).text(feature.name, help);
		} else {
			String value = stated == null ? "" : stated.value.text;
			form.add("general", name, "expression", value).text(feature.name, help).set("expects", "any");
		}
	}

	private static Element typeOf(Element feature, int depth) {
		for (Ref type : feature.types) {
			if (type.target != null) return type.target;
		}
		if (depth < 20) {
			for (Ref redefined : feature.redefines) {
				if (redefined.target != null && redefined.target != feature) return typeOf(redefined.target, depth + 1);
			}
		}
		return null;
	}
}
