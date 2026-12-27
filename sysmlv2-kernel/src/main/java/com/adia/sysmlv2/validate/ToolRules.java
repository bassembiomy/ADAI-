package com.adia.sysmlv2.validate;

import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.model.Annotations;
import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.Refs;
import com.adia.sysmlv2.resolve.Workspace;

/** A value a tool is to deliver should be named somewhere that decides a verified requirement. */
final class ToolRules extends Rules {
	ToolRules(Workspace workspace) {
		super(workspace);
	}

	void run() {
		/* A variable of a definition may be used by any of the cases that share it. */
		Map<Element, Boolean> used = new LinkedHashMap<>();
		for (Element e : workspace.elements) {
			if (e.metaclass.startsWith("VerificationCase") || e.metaclass.startsWith("AnalysisCase")) check(e, used);
		}
		used.forEach((variable, isUsed) -> {
			if (!isUsed) {
				workspace.diagnostics.add(Diagnostic.warning("TOOL_VARIABLE_UNUSED",
						"no requirement uses the tool variable " + label(variable)
								+ "; an inherited feature of the same name may hide it (write Case::" + variable.name + ")",
						variable));
			}
		});
	}

	private void check(Element caseElement, Map<Element, Boolean> used) {
		Set<Element> types = new LinkedHashSet<>();
		List<Element> pending = new ArrayList<>(List.of(caseElement));
		for (int i = 0; i < pending.size(); i++) {
			Element type = pending.get(i);
			if (!type.isLibrary && types.add(type)) pending.addAll(workspace.resolver.generals(type));
		}
		if (types.stream().noneMatch(t -> Annotations.values(t, "ToolExecution") != null)) return;
		if (types.stream().flatMap(t -> t.children.stream()).noneMatch(c -> "objective".equals(c.role))) return;
		Set<Element> named = named(types);
		for (Element type : types) {
			for (Element feature : type.children) {
				// Inputs are handed to the tool and need not appear in a requirement.
				if (feature.name == null || "in".equals(feature.direction)
						|| Annotations.values(feature, "ToolVariable") == null) continue;
				boolean isUsed = named.stream().anyMatch(n -> workspace.resolver.redefinesOrIs(n, feature));
				used.merge(feature, isUsed, Boolean::logicalOr);
			}
		}
	}

	/** Everything named by the case and by the requirements, constraints and calculations it leads to. */
	private Set<Element> named(Set<Element> caseTypes) {
		Set<Element> named = Collections.newSetFromMap(new IdentityHashMap<>());
		Set<Element> visited = Collections.newSetFromMap(new IdentityHashMap<>());
		List<Element> pending = new ArrayList<>(caseTypes);
		for (int i = 0; i < pending.size(); i++) {
			if (!visited.add(pending.get(i))) continue;
			Refs.forEach(pending.get(i), (writer, ref) -> {
				for (Ref.Segment segment : ref.segments) {
					Element target = segment.target;
					if (target == null || target.isLibrary) continue;
					named.add(target);
					if (target.metaclass.contains("Requirement") || target.metaclass.contains("Constraint")
							|| target.metaclass.contains("Calculation")) pending.add(target);
				}
			});
		}
		return named;
	}
}
