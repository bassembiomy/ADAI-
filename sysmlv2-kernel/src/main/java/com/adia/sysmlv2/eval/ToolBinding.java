package com.adia.sysmlv2.eval;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.Map;

import com.adia.sysmlv2.model.Annotations;
import com.adia.sysmlv2.model.Element;

/** A case whose values come from an external tool says nothing until that tool has been run. */
final class ToolBinding {
	private ToolBinding() {
	}

	static boolean isTool(Collection<Element> types) {
		return types.stream().anyMatch(type -> Annotations.values(type, "ToolExecution") != null);
	}

	/** The tool variables of a case by name, the nearest declaration of each. */
	static Collection<Element> variables(Collection<Element> types) {
		Map<String, Element> variables = new LinkedHashMap<>();
		for (Element type : types) {
			for (Element feature : type.children) {
				if (feature.name != null && Annotations.values(feature, "ToolVariable") != null) {
					variables.putIfAbsent(feature.name, feature);
				}
			}
		}
		return variables.values();
	}

	/**
	 * Why the case cannot be judged with these results, or null. The model's own values of tool
	 * variables are only nominal values.
	 */
	static String problem(Collection<Element> types, Map<String, Object> overrides) {
		if (!isTool(types)) return null;
		if (overrides.isEmpty()) return "the tool of this case has not been run";
		for (Element feature : variables(types)) {
			boolean given = overrides.get(feature.name) != null || overrides.get(feature.id) != null
					|| feature.qualifiedName != null && overrides.get(feature.qualifiedName) != null;
			if (!given) return "the tool gave no value for '" + feature.name + "'";
		}
		return null;
	}
}
