package com.adia.sysmlv2.eval;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.resolve.Resolver;

/**
 * Which features are one. A feature stands for all its redefinitions, and one that redefines several
 * makes them one feature in every occurrence that has it, though not beside it.
 */
final class SameFeatures {
	private static final int MAX = 1000;

	private final Resolver resolver;
	private final Map<Element, List<Element>> originals = new IdentityHashMap<>();
	private final Map<Set<Element>, Map<Element, Set<Element>>> joined = new java.util.HashMap<>();

	SameFeatures(Resolver resolver) {
		this.resolver = resolver;
	}

	/** The features that a feature goes back to and that redefine nothing themselves. */
	List<Element> originals(Element feature) {
		List<Element> known = originals.get(feature);
		if (known != null) return known;
		List<Element> result = new ArrayList<>(1);
		List<Element> pending = new ArrayList<>(List.of(feature));
		Set<Element> seen = new HashSet<>();
		for (int i = 0; i < pending.size() && i < MAX; i++) {
			Element next = pending.get(i);
			if (!seen.add(next)) continue;
			List<Element> redefined = resolver.redefinedFeatures(next).stream().filter(e -> !e.isLibrary).toList();
			if (redefined.isEmpty()) result.add(next);
			else pending.addAll(redefined);
		}
		if (result.isEmpty()) result.add(feature);
		originals.put(feature, result);
		return result;
	}

	/** All the original features that are one with this one in an occurrence of the given declarations. */
	Set<Element> of(Set<Element> declarations, Element feature) {
		Element original = originals(feature).get(0);
		Set<Element> together = joined.computeIfAbsent(declarations, this::join).get(original);
		return together == null ? Set.of(original) : together;
	}

	private Map<Element, Set<Element>> join(Set<Element> declarations) {
		Map<Element, Set<Element>> result = new IdentityHashMap<>();
		Map<String, Set<Element>> named = new java.util.HashMap<>();
		for (Element declaration : declarations) {
			for (Element type : resolver.closure(declaration)) {
				for (Element child : type.children) {
					if (!child.isFeature()) continue;
					Set<Element> roots = new LinkedHashSet<>(originals(child));
					// Members of one name that share an original are one, with all the originals of each.
					if (child.name != null) {
						Set<Element> before = named.get(child.name);
						if (before != null && !Collections.disjoint(before, roots)) roots.addAll(before);
						named.put(child.name, roots);
					}
					if (roots.size() < 2) continue;
					Set<Element> one = new LinkedHashSet<>();
					for (Element original : roots) {
						one.add(original);
						one.addAll(result.getOrDefault(original, Set.of()));
					}
					one.forEach(original -> result.put(original, one));
				}
			}
		}
		return result;
	}

	/**
	 * A path of features with each step named by one original of those that are the same there, so
	 * that all the names of a feature give one path.
	 */
	List<Element> path(List<Element> steps) {
		List<Element> result = new ArrayList<>(steps.size());
		Set<Element> context = Set.of();
		for (Element step : steps) {
			Element named = context.isEmpty() ? originals(step).get(0) : of(context, step).iterator().next();
			result.add(named);
			context = context.isEmpty() ? Set.of(step) : declaring(context, step);
		}
		return List.copyOf(result);
	}

	/** The declarations that apply to a step of a path. */
	private Set<Element> declaring(Set<Element> context, Element step) {
		Set<Element> wanted = of(context, step);
		List<Element> found = new ArrayList<>();
		for (Element declaration : context) {
			for (Element type : resolver.closure(declaration)) {
				for (Element child : type.children) {
					if (child.isFeature() && wanted.stream().anyMatch(w -> resolver.redefinesOrIs(child, w))) found.add(child);
				}
			}
		}
		return found.isEmpty() ? Set.of(step) : new LinkedHashSet<>(resolver.mostSpecific(found));
	}
}
