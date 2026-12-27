package com.adia.sysmlv2.validate;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.Words;

/** Missing types and names, unused definitions and unconnected ports. */
final class CompletenessRules extends Rules {
	/** Definitions that are there to be used as types or generals. */
	private static final Set<String> USED_DEFINITIONS = Set.of("PartDefinition", "ItemDefinition", "PortDefinition",
			"AttributeDefinition", "EnumerationDefinition", "OccurrenceDefinition", "ConnectionDefinition",
			"InterfaceDefinition", "AllocationDefinition", "RequirementDefinition", "ConstraintDefinition",
			"CalculationDefinition");

	private final ModelFacts facts;
	private final Map<Element, Element> origins = new IdentityHashMap<>();

	CompletenessRules(ModelFacts facts) {
		super(facts.workspace);
		this.facts = facts;
	}

	void run() {
		for (Element e : facts.elements) {
			untyped(e);
			nameless(e);
		}
		unused();
		unconnected();
	}

	/** A usage that says nothing about its type: no type, general, value or owned content. */
	private boolean saysNothing(Element e) {
		boolean member = e.children.stream().anyMatch(c -> !c.metaclass.equals("Documentation")
				&& !c.metaclass.equals("Comment"));
		return e.types.isEmpty() && e.specializes.isEmpty() && e.redefines.isEmpty() && e.references.isEmpty()
				&& e.value == null && !member && !e.isEnd && !e.isAbstract
				&& (e.role == null || e.role.equals("actor")) && facts.resolver.redefinedFeatures(e).isEmpty();
	}

	private void untyped(Element e) {
		String code = switch (e.metaclass) {
			case "PartUsage" -> "PART_UNTYPED";
			case "AttributeUsage" -> "ATTRIBUTE_UNTYPED";
			case "PortUsage" -> "PORT_UNTYPED";
			default -> null;
		};
		if (code == null || e.name == null || !saysNothing(e)) return;
		String kind = e.metaclass.substring(0, e.metaclass.length() - 5).toLowerCase(java.util.Locale.ROOT);
		report("info", code, "the " + kind + " '" + e.name + "' has no type", e, null);
	}

	private void nameless(Element e) {
		boolean kind = e.metaclass.equals("PartDefinition") || e.metaclass.equals("PartUsage")
				|| e.metaclass.equals("AttributeUsage") || e.metaclass.equals("PortUsage")
				|| e.metaclass.equals("ItemUsage") || e.metaclass.equals("ItemDefinition")
				|| e.metaclass.equals("PortDefinition") || e.metaclass.equals("ActionDefinition")
				|| e.metaclass.equals("StateDefinition") || e.metaclass.equals("RequirementDefinition");
		if (!kind || e.name != null || e.declaredShortName != null || e.role != null || e.isEnd
				|| !e.specializes.isEmpty() || !e.redefines.isEmpty() || !e.references.isEmpty()
				|| !facts.resolver.redefinedFeatures(e).isEmpty()) return;
		report("info", "NAMELESS", Words.aKind(e.metaclass) + " has no name", e, null);
	}

	private void unused() {
		List<Element> candidates = facts.elements.stream()
				.filter(e -> USED_DEFINITIONS.contains(e.metaclass) && !e.isAbstract && e.name != null
						&& e.owner != null && e.owner.owner != null)
				.toList();
		if (candidates.isEmpty()) return;
		Set<Element> used = Collections.newSetFromMap(new IdentityHashMap<>());
		Set<String> unresolved = new HashSet<>();
		for (ModelFacts.Use use : facts.uses()) {
			for (Ref.Segment segment : use.ref().segments) {
				if (segment.target == null) unresolved.add(segment.name);
				else if (!within(use.writer(), segment.target)) used.add(segment.target);
			}
		}
		for (Element e : candidates) {
			if (!used.contains(e) && !unresolved.contains(e.name)) {
				report("info", "DEFINITION_UNUSED", "'" + e.name + "' is not used anywhere", e, null);
			}
		}
	}

	private static boolean within(Element e, Element ancestor) {
		for (Element up = e; up != null; up = up.owner) {
			if (up == ancestor) return true;
		}
		return false;
	}

	/**
	 * In every element whose connectors wire ports, the ports of its parts should be connected. A port
	 * counts as connected if any reference of the model selects it on that part.
	 */
	private void unconnected() {
		Set<Element> contexts = new java.util.LinkedHashSet<>();
		for (Element e : facts.elements) {
			if (e.owner != null && connectsPorts(e)) contexts.add(e.owner);
		}
		if (contexts.isEmpty()) return;
		Map<Element, Set<Element>> selected = new IdentityHashMap<>();
		Set<Element> wired = Collections.newSetFromMap(new IdentityHashMap<>());
		selections(selected, wired);
		Set<List<Element>> reported = new HashSet<>();
		Map<Element, List<Element>> ports = new IdentityHashMap<>();
		for (Element context : contexts) {
			List<Element> members = new ArrayList<>(context.isNamespaceOnly() ? context.children
					: facts.allMembers(context));
			for (Element part : facts.resolver.unredefined(members)) {
				if (!part.metaclass.equals("PartUsage") || part.name == null || !composite(part)) continue;
				// Parts loose in a package are only checked once something of theirs is connected.
				if (context.isNamespaceOnly() && !selected.containsKey(origin(part))) continue;
				if (wired.contains(origin(part))) continue;
				for (Element port : ports.computeIfAbsent(part, this::ports)) {
					Set<Element> found = selected.getOrDefault(origin(part), Set.of());
					if (!found.contains(origin(port)) && reported.add(List.of(origin(part), origin(port)))) {
						report("info", "PORT_UNCONNECTED",
								"port '" + part.name + "." + port.name + "' is not connected", part,
								"Connect it, for example 'connect " + part.name + "." + port.name + " to other.port;'.");
					}
				}
			}
		}
	}

	private static boolean composite(Element part) {
		return !part.isReference && !part.isEnd && !part.isAbstract && part.direction == null && part.role == null
				&& !optional(part);
	}

	private static boolean optional(Element e) {
		if (e.multiplicity == null) return false;
		String text = e.multiplicity.text.trim();
		return text.startsWith("0") || text.equals("*");
	}

	private List<Element> ports(Element part) {
		List<Ref> types = facts.types(part);
		if (types == null) return List.of();
		List<Element> members = facts.allMembers(part);
		return facts.resolver.unredefined(members).stream().filter(p -> p.metaclass.equals("PortUsage")
				&& p.name != null && !p.isAbstract && !optional(p)).toList();
	}

	private Element origin(Element feature) {
		Element known = origins.get(feature);
		if (known == null) {
			// Only a redefinition, written or implied by position or role, goes back to another feature.
			boolean own = feature.redefines.isEmpty() && feature.direction == null && feature.role == null
					&& !feature.isEnd;
			known = own ? feature : facts.resolver.origins(feature).iterator().next();
			origins.put(feature, known);
		}
		return known;
	}

	private boolean connectsPorts(Element e) {
		boolean connector = e.metaclass.equals("ConnectionUsage") || e.metaclass.equals("InterfaceUsage")
				|| e.metaclass.equals("FlowUsage") || e.metaclass.equals("SuccessionFlowUsage")
				|| e.metaclass.equals("BindingConnectorAsUsage");
		if (!connector) return false;
		List<Ref> refs = new ArrayList<>();
		for (Element.End end : e.ends) {
			if (end.ref != null) refs.add(end.ref);
		}
		e.children.stream().filter(c -> c.isEnd).forEach(c -> refs.addAll(c.references));
		return refs.stream().anyMatch(r -> r.segments.stream()
				.anyMatch(s -> s.target != null && s.target.metaclass.equals("PortUsage")));
	}

	/**
	 * Which port of which part some reference selects, and which parts are connected as a whole. A port
	 * selected from inside the part itself counts too.
	 */
	private void selections(Map<Element, Set<Element>> selected, Set<Element> wired) {
		for (ModelFacts.Use use : facts.uses()) {
			List<Element> chain = new ArrayList<>(4);
			for (Ref.Segment segment : use.ref().segments) {
				if (segment.target != null && segment.target.isFeature()) chain.add(segment.target);
			}
			if (chain.isEmpty()) continue;
			for (int i = 1; i < chain.size(); i++) {
				selected.computeIfAbsent(origin(chain.get(i - 1)), k -> new HashSet<>()).add(origin(chain.get(i)));
			}
			Element first = chain.get(0);
			if (first.metaclass.equals("PortUsage")) {
				for (Element up = use.writer(); up != null; up = up.owner) {
					if (up.metaclass.equals("PartUsage")) {
						selected.computeIfAbsent(origin(up), k -> new HashSet<>()).add(origin(first));
					}
				}
			}
			Element last = chain.get(chain.size() - 1);
			String writer = use.writer().metaclass;
			if (last.metaclass.equals("PartUsage") && (writer.equals("ConnectionUsage")
					|| writer.equals("InterfaceUsage"))) wired.add(origin(last));
		}
	}
}
