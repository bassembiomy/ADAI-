package com.adia.sysmlv2.eval;

import java.util.HashSet;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.model.Element;

/**
 * A feature given a whole occurrence as its value is that occurrence, so everything the model states
 * about the feature must be true of it. The occurrence is only read for what it states itself;
 * whatever any redefinition, added type, binding or assertion says about the feature besides must
 * agree with it, or nothing is known.
 */
final class WholePart {
	private static final int MAX_DEPTH = 20;

	private final Evaluator evaluator;
	private final Set<String> comparing = new HashSet<>();

	WholePart(Evaluator evaluator) {
		this.evaluator = evaluator;
	}

	/**
	 * @param feature the redefinition that applies to the occurrence {@code owner}.
	 * @param value what the model gives it; checked only if it is, or holds, occurrences.
	 */
	void check(Element feature, Instance owner, String path, Object value) {
		if (value instanceof List<?> list) {
			list.forEach(item -> check(feature, owner, path, item));
		} else if (value instanceof Instance actual && !actual.unset && actual.element != feature) {
			// Comparing may read the feature again; the comparison under way speaks for that reading.
			String key = System.identityHashCode(feature) + ":" + path;
			if (!comparing.add(key)) return;
			try {
				evaluator.aside(() -> {
					check(feature, new Instance(feature, owner, path), actual, 0);
					return null;
				});
			} finally {
				comparing.remove(key);
			}
		}
	}

	private void check(Element feature, Instance declared, Instance actual, int depth) {
		if (depth > MAX_DEPTH) throw unknown(feature, "is stated too deeply to compare");
		Set<Element> own = evaluator.resolver.closure(actual.element);
		Element statement = evaluator.statementAbout(feature, declared.parent, own);
		if (statement != null) {
			boolean asserted = statement.metaclass.equals("AssertConstraintUsage");
			throw unknown(feature, (asserted ? "has an assertion about it in '" : "has a binding about it in '")
					+ describe(statement.owner) + (asserted ? "' that is not shown to hold" : "'"));
		}
		for (Element stating : evaluator.resolver.closure(feature)) {
			if (own.contains(stating)) continue;
			for (Element member : stating.children) compare(feature, member, declared, actual, depth);
		}
	}

	private void compare(Element feature, Element member, Instance declared, Instance actual, int depth) {
		switch (member.metaclass) {
			case "BindingConnectorAsUsage", "BindingConnector" -> throw unknown(feature,
					"has a binding in '" + describe(member.owner) + "'");
			case "AssertConstraintUsage" -> {
				if (!evaluator.holds(member, actual)) {
					throw unknown(feature, "has an assertion in '" + describe(member.owner) + "' that is not shown to hold");
				}
				return;
			}
			case "AttributeUsage", "ReferenceUsage", "Feature", "PartUsage", "ItemUsage", "PortUsage",
					"OccurrenceUsage" -> {
			}
			default -> {
				return;
			}
		}
		if (member.role != null) return;
		// A member that redefines several features has to agree with the value under each of them.
		for (Element original : evaluator.originals(member)) compare(feature, member, original, declared, actual, depth);
	}

	private void compare(Element feature, Element member, Element root, Instance declared, Instance actual, int depth) {
		try {
			if (member.value != null) {
				Object expected = evaluator.statedValue(member, member, declared, declared.path + "." + member.name);
				if (!evaluator.agree(expected, evaluator.member(actual, root))) {
					throw new Undetermined("the two differ");
				}
			} else {
				Element present = evaluator.effective(actual.element, root);
				boolean body = member.children.stream().anyMatch(Element::isFeature) || !member.types.isEmpty()
						|| member.multiplicity != null;
				if (present == member || !body) return;
				Object found = evaluator.member(actual, root);
				for (Object item : found instanceof List<?> list ? list : List.of(found)) {
					if (item instanceof Instance part) {
						check(member, new Instance(member, declared, declared.path + "." + member.name), part,
								depth + 1);
					}
				}
			}
		} catch (Undetermined e) {
			throw new Undetermined("'" + member.name + "' as stated in '" + describe(member.owner)
					+ "' cannot be shown to agree with the value given to '" + feature.name + "': " + e.getMessage());
		}
	}

	private static String describe(Element element) {
		return element.qualifiedName != null ? element.qualifiedName : String.valueOf(element.name);
	}

	private static Undetermined unknown(Element feature, String what) {
		return new Undetermined("'" + feature.name + "' " + what + " beside the value it is given");
	}
}
