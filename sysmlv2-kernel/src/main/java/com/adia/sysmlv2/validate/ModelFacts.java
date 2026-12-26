package com.adia.sysmlv2.validate;

import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.Refs;
import com.adia.sysmlv2.model.Words;
import com.adia.sysmlv2.resolve.Resolver;
import com.adia.sysmlv2.resolve.Workspace;

/** What several of the model rules ask of one workspace: references, edges and inherited types. */
final class ModelFacts {
	/** A written reference with the element that wrote it. */
	record Use(Element writer, Ref ref) {
	}

	/** A succession or transition between two elements; either end may be unknown. */
	record Edge(Element edge, Element source, String sourceName, Element target) {
	}

	final Workspace workspace;
	final Resolver resolver;
	/** The user elements, without those inside library packages. */
	final List<Element> elements = new ArrayList<>();
	private List<Use> uses;
	private List<Edge> edges;
	private final Map<Element, List<Element>> members = new IdentityHashMap<>();

	ModelFacts(Workspace workspace) {
		this.workspace = workspace;
		this.resolver = workspace.resolver;
		for (Element e : workspace.elements) {
			if (!inLibraryPackage(e)) elements.add(e);
		}
	}

	private static boolean inLibraryPackage(Element e) {
		for (Element up = e; up != null; up = up.owner) {
			if (up.metaclass.equals("LibraryPackage")) return true;
		}
		return false;
	}

	/** Every written reference of the user files. */
	List<Use> uses() {
		if (uses == null) {
			uses = new ArrayList<>();
			for (Element root : workspace.roots) Refs.forEach(root, (e, r) -> uses.add(new Use(e, r)));
		}
		return uses;
	}

	/** All successions and transitions of the user files. */
	List<Edge> edges() {
		if (edges == null) {
			edges = new ArrayList<>();
			for (Element e : workspace.elements) {
				if (!e.metaclass.equals("TransitionUsage") && !e.metaclass.equals("SuccessionAsUsage")) continue;
				Element.End source = end(e, "source");
				Element.End target = end(e, "target");
				if (source == null || target == null) continue;
				String sourceName = source.ref != null ? source.ref.simpleName() : null;
				edges.add(new Edge(e, element(source), sourceName, element(target)));
			}
		}
		return edges;
	}

	static Element.End end(Element e, String role) {
		for (Element.End end : e.ends) {
			if (end.role.equals(role)) return end;
		}
		return null;
	}

	static Element element(Element.End end) {
		return end.ref != null ? end.ref.target : end.element;
	}

	/** The user elements that are the element or a general of it. */
	List<Element> closure(Element e) {
		return members.computeIfAbsent(e, k -> new ArrayList<>(resolver.closure(k)));
	}

	/** The members of an element and its user generals. */
	List<Element> allMembers(Element e) {
		List<Element> found = new ArrayList<>();
		for (Element type : closure(e)) found.addAll(type.children);
		return found;
	}

	/**
	 * The types a feature has, declared or inherited through redefinition, subsetting and referencing.
	 * Null if one of them cannot be told.
	 */
	List<Ref> types(Element feature) {
		List<Ref> found = new ArrayList<>(1);
		return types(feature, found, new LinkedHashSet<>()) ? found : null;
	}

	private boolean types(Element feature, List<Ref> found, Set<Element> seen) {
		if (!seen.add(feature)) return true;
		if (!feature.types.isEmpty()) {
			for (Ref ref : feature.types) {
				if (ref.target == null) return false;
				found.add(ref);
			}
			return true;
		}
		if (feature.isLibrary) return true;
		for (List<Ref> refs : List.of(feature.specializes, feature.references)) {
			for (Ref ref : refs) {
				if (ref.target == null || !types(ref.target, found, seen)) return false;
			}
		}
		for (Ref ref : feature.redefines) {
			if (ref.target == null) return false;
		}
		for (Element redefined : resolver.redefinedFeatures(feature)) {
			if (!types(redefined, found, seen)) return false;
		}
		return true;
	}

	/** The direction of a feature, its own or that of the feature it redefines. */
	String direction(Element feature) {
		Set<Element> seen = new LinkedHashSet<>();
		List<Element> pending = new ArrayList<>(List.of(feature));
		for (int i = 0; i < pending.size() && i < 100; i++) {
			Element next = pending.get(i);
			if (next.direction != null) return next.direction;
			if (seen.add(next)) pending.addAll(resolver.redefinedFeatures(next));
		}
		return null;
	}

	static String name(Element e) {
		return e.name != null ? e.name : Words.kind(e.metaclass);
	}
}
