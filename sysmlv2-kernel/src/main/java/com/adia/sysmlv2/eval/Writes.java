package com.adia.sysmlv2.eval;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.resolve.Resolver;

/**
 * The features that behaviour in the model writes: targets of assignments and flows, and features
 * bound to an output of an action. Behaviour is not executed, so what the model states as their value
 * proves nothing.
 */
final class Writes {
	private final Resolver resolver;
	private final Set<Element> features = new LinkedHashSet<>();
	/** Names of targets that cannot be resolved: any feature of such a name may be meant. */
	private final Set<String> names = new HashSet<>();

	Writes(Resolver resolver, Collection<Element> elements) {
		this.resolver = resolver;
		elements.forEach(this::collect);
	}

	private void collect(Element e) {
		switch (e.metaclass) {
			case "AssignmentActionUsage" -> e.ends.stream().filter(end -> end.role.equals("target"))
					.forEach(end -> add(end.expr));
			case "FlowUsage", "SuccessionFlowUsage" -> flowTargets(e).forEach(this::add);
			case "BindingConnectorAsUsage" -> {
				List<Ref> ends = e.ends.stream().map(end -> end.ref).filter(ref -> ref != null).toList();
				if (ends.size() == 2) {
					for (int i = 0; i < 2; i++) {
						if (isOutput(ends.get(i).target)) add(ends.get(1 - i));
					}
				}
			}
			default -> {
				if (isOutput(e) && e.value != null && e.owner != null && e.owner.metaclass.endsWith("ActionUsage")) {
					add(e.value.expr);
				}
			}
		}
	}

	/** An output of behaviour. A port's output only shows the feature bound to it and writes nothing. */
	private static boolean isOutput(Element e) {
		return e != null && e.role == null && !ofPort(e) && ("out".equals(e.direction) || "inout".equals(e.direction));
	}

	private static boolean ofPort(Element e) {
		return e.owner != null && (e.owner.metaclass.equals("PortUsage") || e.owner.metaclass.equals("PortDefinition"));
	}

	private static List<Ref> flowTargets(Element flow) {
		List<Ref> targets = new ArrayList<>();
		int unnamed = 0;
		for (Element.End end : flow.ends) {
			boolean target = end.role.equals("target") || end.role.equals("end") && unnamed++ > 0;
			if (target && end.ref != null) targets.add(end.ref);
		}
		return targets;
	}

	/** An assignment target: a name or chain, possibly indexed. */
	private void add(Expr x) {
		if (x == null) return;
		if (x.kind == Expr.Kind.INDEX) add(x.args.get(0));
		else if (x.ref != null) add(x.ref);
	}

	private void add(Ref ref) {
		if (ref.target == null) {
			names.add(ref.simpleName());
		} else if (ref.segments.stream().anyMatch(s -> s.chained)) {
			// A path names an occurrence, which other routes may read through a declaration this one is no
			// redefinition of; all of them start at the same original feature.
			addOriginals(ref.target, new HashSet<>());
		} else {
			features.add(ref.target);
		}
	}

	private void addOriginals(Element feature, Set<Element> seen) {
		if (!seen.add(feature)) return;
		List<Element> redefined = resolver.redefinedFeatures(feature);
		if (redefined.isEmpty()) features.add(feature);
		else redefined.forEach(e -> addOriginals(e, seen));
	}

	/** True if the feature, or one it redefines, is written. */
	boolean includes(Element feature) {
		if (feature.name != null && names.contains(feature.name)) return true;
		return !features.isEmpty() && features.stream().anyMatch(w -> resolver.redefinesOrIs(feature, w));
	}
}
