package com.adia.sysmlv2.validate;

import com.adia.sysmlv2.eval.Evaluator;
import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.resolve.Workspace;

/** A quantity attribute's value must have the dimension of its quantity kind. */
final class UnitRules extends Rules {
	UnitRules(Workspace workspace) {
		super(workspace);
	}

	void run() {
		Evaluator evaluator = new Evaluator(workspace.resolver, null);
		for (Element e : workspace.elements) {
			if (e.value == null || !e.metaclass.equals("AttributeUsage")) continue;
			if (evaluator.hasDimensionMismatch(e)) {
				workspace.diagnostics.add(Diagnostic.warning("UNIT",
						"the value of " + label(e) + " does not have the dimension of its quantity", e));
			}
		}
	}
}
