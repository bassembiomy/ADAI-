package com.adia.sysmlv2.eval;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.resolve.Resolver;

/**
 * The features an element can read indirectly: through the calculations, functions and constraints
 * it calls and through the values of the features it names, transitively. It does not depend on a
 * context, so it covers every occurrence of those features.
 */
final class Reach {
	/** @param unknown something called cannot be followed, so any feature may be read. */
	record Read(Set<Element> features, boolean indirect, boolean unknown) {
	}

	private final Resolver resolver;
	private final SameFeatures same;
	private final Collection<Element> elements;
	private Map<Element, List<Element>> redefinitions;

	Reach(Resolver resolver, Collection<Element> elements) {
		this.resolver = resolver;
		this.same = new SameFeatures(resolver);
		this.elements = elements;
	}

	Read from(Element start) {
		return new Walk().run(start);
	}

	private static boolean isBehaviour(Element e) {
		return e.metaclass.contains("Calculation") || e.metaclass.contains("Constraint")
				|| e.metaclass.equals("Function") || e.metaclass.equals("Predicate");
	}

	private List<Element> redefinitionsOf(Element feature) {
		if (redefinitions == null) {
			redefinitions = new IdentityHashMap<>();
			for (Element e : elements) {
				for (Element redefined : resolver.redefinedFeatures(e)) {
					redefinitions.computeIfAbsent(redefined, k -> new ArrayList<>(1)).add(e);
				}
			}
		}
		return redefinitions.getOrDefault(feature, List.of());
	}

	private final class Walk {
		private final Set<Element> features = new HashSet<>();
		private final Set<Element> visited = new HashSet<>();
		private final List<Element> pending = new ArrayList<>();
		private boolean indirect;
		private boolean unknown;

		Read run(Element start) {
			visit(start);
			for (int i = 0; i < pending.size(); i++) {
				Element e = pending.get(i);
				if (e.expression != null) read(e.expression);
				e.extraExpressions.forEach(this::read);
				if (e.value != null) read(e.value.expr);
				e.children.forEach(this::visit);
				resolver.generals(e).forEach(this::visit);
			}
			return new Read(features, indirect, unknown);
		}

		private void visit(Element e) {
			if (!e.isLibrary && visited.add(e)) pending.add(e);
		}

		private void read(Expr x) {
			x.args.forEach(this::read);
			if (x.body != null) visit(x.body);
			if (x.ref == null) return;
			boolean call = x.kind == Expr.Kind.INVOKE || x.kind == Expr.Kind.ARROW || x.kind == Expr.Kind.NEW;
			if (x.ref.target == null) {
				unknown |= call || x.kind == Expr.Kind.NAME || x.kind == Expr.Kind.CHAIN;
				return;
			}
			for (Ref.Segment segment : x.ref.segments) {
				if (segment.target != null && segment.target != x.ref.target) follow(segment.target, false);
			}
			follow(x.ref.target, call);
		}

		/** A named part is not entered: only what is computed from its features is read. */
		private void follow(Element target, boolean call) {
			if (target.isLibrary) return;
			if (target.isFeature()) features.addAll(same.originals(target));
			if (Occurrences.isOccurrence(target) && !call) return;
			List<Element> all = new ArrayList<>(List.of(target));
			for (int i = 0; i < all.size() && all.size() < 1000; i++) all.addAll(redefinitionsOf(all.get(i)));
			boolean computed = call || isBehaviour(target) || all.stream().anyMatch(e -> e.value != null && refers(e.value.expr));
			if (!computed) return;
			indirect = true;
			if (call && isBehaviour(target) && !hasResult(target, new HashSet<>())) unknown = true;
			all.forEach(this::visit);
		}

		/** A value written out as literals and units reads nothing. */
		private boolean refers(Expr x) {
			if (x.ref != null && (x.ref.target == null || !x.ref.target.isLibrary)) return true;
			return x.body != null || x.args.stream().anyMatch(this::refers);
		}

		private boolean hasResult(Element behaviour, Set<Element> seen) {
			if (!seen.add(behaviour)) return false;
			if (behaviour.expression != null
					|| behaviour.children.stream().anyMatch(c -> "return".equals(c.role) && c.value != null)) return true;
			return resolver.generals(behaviour).stream().anyMatch(g -> !g.isLibrary && hasResult(g, seen));
		}
	}
}
