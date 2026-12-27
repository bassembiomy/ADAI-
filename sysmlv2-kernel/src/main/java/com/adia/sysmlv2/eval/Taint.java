package com.adia.sysmlv2.eval;

import java.util.Collection;
import java.util.IdentityHashMap;
import java.util.Map;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.resolve.Workspace;

/** Which elements have an error in them, so that nothing resting on them is reported as holding. */
final class Taint {
	private final Map<Element, String> errors = new IdentityHashMap<>();
	/** An error that belongs to no element, or a syntax error: text may have been lost anywhere. */
	private String everywhere;

	Taint(Workspace workspace) {
		for (Diagnostic d : workspace.diagnostics) {
			if (!d.severity().equals("error")) continue;
			if (d.code().equals("SYNTAX")) everywhere = "the model has syntax errors";
			else if (d.element() == null) everywhere = "the model has errors: " + d.message();
			for (Element e = d.element(); e != null && !e.isNamespaceOnly(); e = e.owner) {
				errors.putIfAbsent(e, "the model has errors: " + d.message());
			}
		}
	}

	/** Why a result resting on these elements cannot be trusted, or null. */
	String obstacle(Collection<Element> involved) {
		if (everywhere != null) return everywhere;
		if (errors.isEmpty()) return null;
		return involved.stream().map(errors::get).filter(m -> m != null).findFirst().orElse(null);
	}
}
