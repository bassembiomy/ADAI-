package com.adia.sysmlv2.validate;

import java.util.Map;

import com.adia.sysmlv2.eval.DesignLinks;
import com.adia.sysmlv2.eval.ModelEvaluator;
import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.resolve.Workspace;

/**
 * Design links that are not complete, and requirements that the design decides without a case.
 */
final class DesignRules extends Rules {
	DesignRules(Workspace workspace) {
		super(workspace);
	}

	void run() {
		if (!DesignLinks.isUsed(workspace)) return;
		// Linking changes the values of the workspace, which everything after the validation reads again.
		DesignLinks links = DesignLinks.of(workspace);
		try {
			check(links);
		} finally {
			links.restore(workspace);
		}
	}

	private void check(DesignLinks links) {
		links.sources().forEach((part, source) -> {
			if (!source.isComplete()) {
				warning("DESIGN_SOURCE", "the design of " + label(part) + " has no tool name or uri", part);
			}
		});
		for (DesignLinks.Link link : links.links().values()) {
			Element feature = link.feature();
			String problem = !DesignLinks.isAttribute(feature) ? label(feature) + " is not an attribute"
					: link.name().isEmpty() ? label(feature) + " does not say what it is called in the design"
							: links.sourceOf(link) == null ? label(feature) + " is not in a part that states its design"
									: null;
			if (problem != null) warning("DESIGN_VALUE", "the design value of " + problem, feature);
		}
		for (Element feature : links.typed()) {
			warning("DESIGN_VALUE_TYPED", "the value written for " + label(feature) + " is not used; the design gives it",
					feature);
		}
		decided();
	}

	/** A requirement judged on the design needs no verification case. */
	private void decided() {
		if (workspace.diagnostics.stream().noneMatch(d -> d.code().equals("REQUIREMENT_UNVERIFIED"))) return;
		ModelEvaluator evaluator = new ModelEvaluator(workspace, Map.of());
		workspace.diagnostics.removeIf((Diagnostic d) -> d.code().equals("REQUIREMENT_UNVERIFIED") && d.element() != null
				&& evaluator.design(d.element()) != null);
	}
}
