package com.adia.sysmlv2.validate;

import java.util.List;

import com.adia.sysmlv2.eval.Quantity.Temperature;
import com.adia.sysmlv2.eval.Temperatures;
import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.resolve.Workspace;

/** A temperature is stated on an absolute scale ('°C_abs'); '°C' and '°F' state differences. */
final class TemperatureRules extends Rules {
	private static final List<String> COMPARISONS = List.of("<", ">", "<=", ">=", "==", "!=", "===", "!==");

	private final Temperatures temperatures;

	TemperatureRules(Workspace workspace) {
		super(workspace);
		temperatures = new Temperatures(workspace.resolver);
	}

	void run() {
		for (Element e : workspace.elements) {
			if (e.value != null && temperatures.isAbsoluteFeature(e)
					&& temperatures.kind(e.value.expr) == Temperature.DIFFERENCE) {
				report(e);
			}
			Elements.forEachExpression(e, x -> comparisons(x, e));
		}
	}

	private void comparisons(Expr x, Element context) {
		if (x.kind == Expr.Kind.BINARY && COMPARISONS.contains(x.op)
				&& Temperatures.incomparable(temperatures.kind(x.args.get(0)), temperatures.kind(x.args.get(1)))) {
			report(context);
		}
		for (Expr arg : x.args) comparisons(arg, context);
	}

	private void report(Element element) {
		workspace.diagnostics.add(Diagnostic.warning("TEMPERATURE_DIFFERENCE",
				"'°C' and '°F' are temperature differences and cannot be compared with a temperature; "
						+ "use '°C_abs' or '°F_abs' for a temperature",
				element));
	}
}
