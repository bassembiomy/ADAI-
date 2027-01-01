package com.adia.sysmlv2.validate;

import java.util.List;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.resolve.Workspace;

/**
 * A constraint whose result is nothing but a feature has to name one that is true or false. Only what is known to hold
 * something else is reported: a feature of unknown type may well be a truth value.
 */
final class ConditionRules extends Rules {
	private static final List<String> OTHERS = List.of("ScalarValues::NumericalValue", "ScalarValues::String",
			"Quantities::TensorQuantityValue", "Items::Item");

	ConditionRules(Workspace workspace) {
		super(workspace);
	}

	void run() {
		for (Element e : workspace.elements) {
			Expr x = e.expression;
			if (x == null || x.kind != Expr.Kind.NAME || !e.metaclass.contains("Constraint") || x.ref.target == null
					|| !holdsOther(x.ref.target)) continue;
			String name = x.ref.text;
			workspace.diagnostics.add(new Diagnostic("warning", "CONDITION_NOT_BOOLEAN", "'" + name
					+ "' is not true or false", e.file, x.ref.start(), x.ref.end(), e,
					"Compare it, such as '" + name + " <= limit'.", List.of()));
		}
	}

	private boolean holdsOther(Element feature) {
		if (!feature.isFeature() || conforms(feature, "ScalarValues::Boolean")) return false;
		if (OTHERS.stream().anyMatch(type -> conforms(feature, type))) return true;
		// Without a type that says so, the value may: a number, a text or a quantity with its unit.
		Expr value = feature.value == null ? null : feature.value.expr;
		return value != null && (value.kind == Expr.Kind.QUANTITY
				|| value.kind == Expr.Kind.LITERAL && !(value.value instanceof Boolean));
	}

	private boolean conforms(Element feature, String qualifiedName) {
		Element type = workspace.resolver.find(qualifiedName);
		return type != null && workspace.resolver.conforms(feature, type);
	}
}
