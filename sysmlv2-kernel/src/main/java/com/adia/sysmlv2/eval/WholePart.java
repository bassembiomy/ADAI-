package com.adia.sysmlv2.eval;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.resolve.Resolver;

/**
 * A feature given a whole occurrence as its value is that occurrence, so everything the model states
 * about the feature must be true of it. The occurrence is only read for what it states itself;
 * whatever any redefinition, added type, binding or assertion says about the feature besides must
 * agree with it, or nothing is known.
 */
final class WholePart {
	private static final int MAX_DEPTH = 20;

	private final Evaluator evaluator;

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
			check(feature, new Instance(feature, owner, path), actual, 0);
		}
	}

	private void check(Element feature, Instance declared, Instance actual, int depth) {
		if (depth > MAX_DEPTH) throw unknown(feature, "is stated too deeply to compare");
		Set<Element> own = closure(actual.element);
		Element statement = evaluator.statementAbout(feature, declared.parent, own);
		if (statement != null) {
			throw unknown(feature, "has something stated about it in '" + describe(statement) + "'");
		}
		for (Element stating : closure(feature)) {
			if (own.contains(stating)) continue;
			for (Element member : stating.children) compare(feature, member, declared, actual, depth);
		}
	}

	private void compare(Element feature, Element member, Instance declared, Instance actual, int depth) {
		switch (member.metaclass) {
			case "BindingConnectorAsUsage", "BindingConnector", "AssertConstraintUsage" -> throw unknown(feature,
					"has a binding or assertion in '" + describe(member.owner) + "'");
			case "AttributeUsage", "ReferenceUsage", "Feature", "PartUsage", "ItemUsage", "PortUsage",
					"OccurrenceUsage" -> {
			}
			default -> {
				return;
			}
		}
		if (member.role != null) return;
		Resolver resolver = evaluator.resolver;
		Element root = Bindings.canonical(resolver, member);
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

	private Set<Element> closure(Element element) {
		Set<Element> result = new LinkedHashSet<>();
		List<Element> pending = new ArrayList<>(List.of(element));
		for (int i = 0; i < pending.size(); i++) {
			Element next = pending.get(i);
			if (next.isLibrary || !result.add(next)) continue;
			pending.addAll(evaluator.resolver.generals(next));
		}
		return result;
	}
}
