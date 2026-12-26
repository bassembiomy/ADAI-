package com.adia.sysmlv2.validate;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;

/**
 * Whether connected ports, flows, bindings and satisfactions make sense. Anything unknown, unresolved
 * or from a library makes a rule silent.
 */
final class ConnectionRules extends Rules {
	private final ModelFacts facts;

	/** One end of a connector as written: the features selected one after the other. */
	private record End(List<Element> chain, String text) {
		Element leaf() {
			return chain.get(chain.size() - 1);
		}

		/** A port or parameter of the context itself rather than of a part inside it. */
		boolean boundary() {
			Element first = chain.get(0);
			boolean owned = first.owner != null && !first.owner.isNamespaceOnly();
			return owned && (first.metaclass.equals("PortUsage") || chain.size() == 1 && first.direction != null);
		}
	}

	/** A directed feature of a port, with the direction seen from the port usage. */
	private record Item(Element feature, String direction, Element type) {
	}

	ConnectionRules(ModelFacts facts) {
		super(facts.workspace);
		this.facts = facts;
	}

	void run() {
		for (Element e : facts.elements) {
			switch (e.metaclass) {
				case "ConnectionUsage", "InterfaceUsage" -> connection(e);
				case "FlowUsage", "SuccessionFlowUsage" -> flow(e);
				case "BindingConnectorAsUsage" -> binding(e);
				case "SatisfyRequirementUsage" -> satisfy(e);
				default -> {
				}
			}
		}
	}

	private static List<End> ends(Element e) {
		List<End> found = new ArrayList<>(2);
		for (Element.End end : e.ends) {
			if (!end.role.equals("end") && !end.role.equals("source") && !end.role.equals("target")) continue;
			if (end.ref == null || end.ref.target == null) return List.of();
			List<Element> chain = new ArrayList<>(2);
			for (Ref.Segment segment : end.ref.segments) {
				if (segment.target == null) return List.of();
				if (!segment.target.isNamespaceOnly() && !segment.target.isDefinition()) chain.add(segment.target);
			}
			if (chain.isEmpty()) return List.of();
			found.add(new End(chain, end.ref.text));
		}
		return found.size() == 2 ? found : List.of();
	}

	private void connection(Element e) {
		if (!e.types.isEmpty() || !e.specializes.isEmpty() || !e.redefines.isEmpty()) return;
		List<End> ends = ends(e);
		if (ends.isEmpty()) return;
		End a = ends.get(0);
		End b = ends.get(1);
		if (!a.leaf().metaclass.equals("PortUsage") || !b.leaf().metaclass.equals("PortUsage")) return;
		Ref first = portType(a.leaf());
		Ref second = portType(b.leaf());
		if (first == null || second == null) return;
		List<Item> from = items(a);
		List<Item> to = items(b);
		if (from == null || to == null || from.isEmpty() || to.isEmpty()) return;
		boolean related = related(first.target, second.target);
		boolean typed = from.stream().allMatch(x -> x.type() != null) && to.stream().allMatch(y -> y.type() != null);
		if (!related && typed && from.stream().noneMatch(x -> to.stream().anyMatch(y -> fits(x.type(), y.type())))) {
			report("warning", "CONNECTION_TYPES", "'" + a.text() + "' of type '" + ModelFacts.name(first.target)
					+ "' cannot be connected to '" + b.text() + "' of type '" + ModelFacts.name(second.target) + "'", e,
					"Type '" + b.text() + "' as '~" + ModelFacts.name(first.target)
							+ "', or connect it to a port that carries the same items.");
			return;
		}
		boolean delegation = a.boundary() != b.boundary();
		for (Item x : from) {
			List<Item> partners = to.stream().filter(y -> related ? sameFeature(x.feature(), y.feature())
					: fits(x.type(), y.type())).toList();
			if (partners.isEmpty() || !partners.stream().allMatch(y -> clash(x, y, delegation))) continue;
			String name = ModelFacts.name(x.feature());
			report("warning", "CONNECTION_DIRECTION", delegation
					? "delegation between '" + a.text() + "' and '" + b.text() + "' changes the direction of '" + name
							+ "' from '" + x.direction() + "' to '" + partners.get(0).direction() + "'"
					: "both '" + a.text() + "' and '" + b.text() + "' have '" + name + "' as '" + x.direction()
							+ "', so the directions clash", e, delegation
									? "Give both ports the same definition and conjugation."
									: "Type one of the two ports as the conjugate, for example '~"
											+ ModelFacts.name(second.target) + "'.");
			return;
		}
	}

	private static boolean clash(Item x, Item y, boolean delegation) {
		if (x.direction().equals("inout") || y.direction().equals("inout")) return false;
		return x.direction().equals(y.direction()) != delegation;
	}

	/** The one user port definition that types a port, or null. */
	private Ref portType(Element port) {
		List<Ref> types = facts.types(port);
		if (types == null || types.size() != 1) return null;
		Element type = types.get(0).target;
		return type.isLibrary || !type.metaclass.equals("PortDefinition") ? null : types.get(0);
	}

	/** The directed features of a port; null if a type cannot be told. A feature may have no type. */
	private List<Item> items(End end) {
		Element port = end.leaf();
		boolean conjugated = conjugated(end.chain(), end.chain().size());
		List<Element> features = new ArrayList<>();
		for (Element member : facts.allMembers(port)) {
			if (member.isFeature() && facts.direction(member) != null) features.add(member);
		}
		List<Item> items = new ArrayList<>();
		for (Element feature : facts.resolver.unredefined(features)) {
			List<Ref> types = facts.types(feature);
			if (types == null || types.size() > 1) return null;
			String direction = facts.direction(feature);
			if (conjugated && feature.owner != port) direction = flip(direction);
			items.add(new Item(feature, direction, types.isEmpty() ? null : types.get(0).target));
		}
		return items;
	}

	/** Whether the first {@code length} features of a chain reverse directions an odd number of times. */
	private boolean conjugated(List<Element> chain, int length) {
		boolean conjugated = false;
		for (int i = 0; i < length; i++) {
			Element step = chain.get(i);
			if (!step.metaclass.equals("PortUsage")) continue;
			List<Ref> types = facts.types(step);
			if (types != null && types.size() == 1 && types.get(0).conjugated) conjugated = !conjugated;
		}
		return conjugated;
	}

	private static String flip(String direction) {
		return direction.equals("in") ? "out" : direction.equals("out") ? "in" : direction;
	}

	private boolean related(Element a, Element b) {
		return facts.resolver.conforms(a, b) || facts.resolver.conforms(b, a)
				|| !Collections.disjoint(facts.closure(a), facts.closure(b));
	}

	private boolean fits(Element a, Element b) {
		return a != null && b != null && (facts.resolver.conforms(a, b) || facts.resolver.conforms(b, a));
	}

	private boolean sameFeature(Element a, Element b) {
		return a.name != null && a.name.equals(b.name) || !Collections.disjoint(facts.resolver.origins(a),
				facts.resolver.origins(b));
	}

	private void flow(Element e) {
		List<End> ends = ends(e);
		if (ends.isEmpty()) return;
		End source = ends.get(0);
		End target = ends.get(1);
		if ("in".equals(seen(source))) {
			report("warning", "FLOW_DIRECTION", "the flow starts at '" + source.text() + "', which only takes in", e,
					"Start the flow at an output: 'flow from " + target.text() + " to " + source.text() + ";'.");
		} else if ("out".equals(seen(target))) {
			report("warning", "FLOW_DIRECTION", "the flow ends at '" + target.text() + "', which only gives out", e,
					"End the flow at an input, or conjugate the port of '" + target.text() + "'.");
		}
	}

	/** The direction of a flow end as seen by the connector, or null. */
	private String seen(End end) {
		Element leaf = end.leaf();
		String direction = facts.direction(leaf);
		if (direction == null) return null;
		int steps = end.chain().size() - 1;
		boolean declaredOnPort = steps > 0 && leaf.owner == end.chain().get(steps - 1);
		boolean reversed = !declaredOnPort && conjugated(end.chain(), steps);
		return reversed != end.boundary() ? flip(direction) : direction;
	}

	private void binding(Element e) {
		List<End> ends = ends(e);
		if (ends.isEmpty()) return;
		Set<String> first = families(ends.get(0).leaf());
		Set<String> second = families(ends.get(1).leaf());
		if (first == null || second == null || !Collections.disjoint(numbers(first), numbers(second))) return;
		String a = first.iterator().next();
		String b = second.iterator().next();
		report("warning", "BINDING_TYPES", "'" + ends.get(0).text() + "' (" + a + ") is bound to '" + ends.get(1).text()
				+ "' (" + b + "), which can never be equal", e, null);
	}

	private static Set<String> numbers(Set<String> families) {
		Set<String> found = new HashSet<>();
		for (String family : families) found.add(family.equals("Integer") ? "Real" : family);
		return found;
	}

	/** The scalar kinds (text, truth value, number) of a feature, or null if that cannot be told. */
	private Set<String> families(Element feature) {
		List<Ref> types = facts.types(feature);
		if (types == null || types.isEmpty()) return null;
		Set<String> found = new HashSet<>();
		for (Ref ref : types) {
			String family = family(ref.target, new HashSet<>());
			if (family == null) return null;
			found.add(family);
		}
		return found;
	}

	private String family(Element type, Set<Element> seen) {
		String qualified = type.qualifiedName;
		if (type.isLibrary && qualified != null && qualified.startsWith("ScalarValues::")) {
			return switch (type.name) {
				case "String" -> "String";
				case "Boolean" -> "Boolean";
				case "Integer" -> "Integer";
				case "Natural" -> "Integer";
				case "Positive" -> "Integer";
				case "Real", "Rational", "Complex", "Number", "NumericalValue" -> "Real";
				default -> null;
			};
		}
		if (type.isLibrary || !seen.add(type)) return null;
		for (Element general : facts.resolver.generals(type)) {
			String family = family(general, seen);
			if (family != null) return family;
		}
		return null;
	}

	private void satisfy(Element e) {
		for (Element.End end : e.ends) {
			if (!end.role.equals("by") || end.ref == null || end.ref.target == null) continue;
			Element by = end.ref.target;
			if (by.isDefinition() && !by.isLibrary) {
				report("warning", "SATISFY_DEFINITION",
						"a requirement is satisfied by '" + end.ref.text + "', which is a definition, not a usage", e,
						"Declare a usage and name it: 'part x : " + end.ref.text + "; satisfy ... by x;'.");
			}
		}
	}
}
