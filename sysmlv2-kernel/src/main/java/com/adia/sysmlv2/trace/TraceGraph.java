package com.adia.sysmlv2.trace;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.resolve.Workspace;

/** The digital thread: named elements, external artefacts and what depends on what. */
public final class TraceGraph {
	public record Node(String id, String kind, String name, String qualifiedName) {
	}

	/** {@code sourceDepends} tells which end is affected by a change to the other. */
	public record Edge(String source, String target, String kind, boolean sourceDepends) {
	}

	/** An artefact outside the model linked to one of its elements. */
	public record External(String id, String kind, String name, String elementId, String relation) {
	}

	public record Result(List<Node> nodes, List<Edge> edges, List<List<String>> paths) {
	}

	public enum Direction {
		/** What is affected by a change. */
		DOWNSTREAM,
		/** What the element depends on. */
		UPSTREAM,
		BOTH
	}

	private static final Set<String> ANNOTATIONS = Set.of("Comment", "Documentation", "TextualRepresentation",
			"MetadataUsage", "MetadataFeature", "ElementFilterMembership");

	private final Model model;
	private final Map<String, Node> nodes = new LinkedHashMap<>();
	private final Set<Edge> edges = new LinkedHashSet<>();

	public TraceGraph(Workspace workspace, List<External> externals) {
		this.model = new Model(workspace);
		for (Element e : workspace.elements) {
			if (significant(e)) node(e);
		}
		workspace.elements.forEach(this::declared);
		stated(workspace);
		for (External x : externals) {
			if (!nodes.containsKey(x.elementId())) continue;
			nodes.putIfAbsent(x.id(), new Node(x.id(), x.kind(), x.name(), null));
			edges.add(new Edge(x.elementId(), x.id(), x.relation(), true));
		}
	}

	private static boolean significant(Element e) {
		boolean named = e.declaredName != null || e.declaredShortName != null;
		boolean internal = "subject".equals(e.role) || "objective".equals(e.role) || "actor".equals(e.role)
				|| "stakeholder".equals(e.role) || e.direction != null;
		return named && !internal && !e.isImport() && !ANNOTATIONS.contains(e.metaclass);
	}

	private void node(Element e) {
		nodes.put(e.id, new Node(e.id, e.metaclass, e.name != null ? e.name : e.declaredShortName, e.qualifiedName));
	}

	/** The node standing for an element: itself or its nearest significant owner. */
	private String lift(Element e) {
		for (Element current = e; current != null; current = current.owner) {
			if (current.isLibrary) return null;
			if (current.id != null && nodes.containsKey(current.id)) return current.id;
		}
		return null;
	}

	private void edge(Element source, Element target, String kind, boolean sourceDepends) {
		if (source == null || target == null) return;
		String from = lift(source);
		String to = lift(target);
		if (from != null && to != null && !from.equals(to)) edges.add(new Edge(from, to, kind, sourceDepends));
	}

	/** Relationships an element states by its own declaration. */
	private void declared(Element e) {
		e.types.forEach(r -> edge(e, r.target, "typedBy", true));
		String narrowing = e.isDefinition() ? "specializes" : "subsets";
		e.specializes.forEach(r -> edge(e, r.target, narrowing, true));
		e.redefines.forEach(r -> edge(e, r.target, "redefines", true));
		if ("verify".equals(e.role)) edge(e, Model.subjectRequirement(e), "verifies", true);
		boolean usage = e.metaclass.equals("SatisfyRequirementUsage") || "verify".equals(e.role);
		if (!usage) e.references.forEach(r -> edge(e, r.target, "uses", true));
		Elements.forEachExpression(e, x -> uses(e, x));
		if (e.owner != null && significant(e) && isPart(e)) edge(e.owner, e, "contains", true);
	}

	private static boolean isPart(Element e) {
		return (e.metaclass.equals("PartUsage") || e.metaclass.equals("ItemUsage")) && !e.isReference;
	}

	private void uses(Element e, Expr x) {
		if (x.ref != null) {
			for (Ref.Segment segment : x.ref.segments) {
				Element target = segment.target;
				// A feature of the element's own context says nothing about a dependency.
				if (target != null && !target.isNamespaceOnly()) edge(e, target, "uses", true);
			}
		}
		x.args.forEach(arg -> uses(e, arg));
	}

	private void stated(Workspace workspace) {
		model.satisfactions().forEach(l -> edge(l.source(), l.target(), "satisfies", false));
		model.allocations().forEach(l -> edge(l.source(), l.target(), "allocates", false));
		model.derivations().forEach(l -> edge(l.source(), l.target(), "derives", true));
		for (Element e : workspace.elements) {
			if (e.metaclass.equals("Dependency")) {
				String kind = model.isRefinement(e) ? "refines" : "depends";
				Model.ends(e).forEach(l -> edge(l.source(), l.target(), kind, true));
			} else if (!e.metaclass.equals("AllocationUsage") && !model.isDerivation(e) && isConnector(e)) {
				Model.ends(e).forEach(l -> edge(l.source(), l.target(), "connects", true));
			}
		}
	}

	private static boolean isConnector(Element e) {
		return e.metaclass.startsWith("Connection") || e.metaclass.startsWith("Interface")
				|| e.metaclass.startsWith("Flow") || e.metaclass.startsWith("Binding")
				|| e.metaclass.startsWith("Connector") || e.metaclass.startsWith("SuccessionFlow");
	}

	public Result all() {
		return new Result(List.copyOf(nodes.values()), List.copyOf(edges), List.of());
	}

	/**
	 * The part of the thread reached from an element. 'Both' is the union of the two one-way walks, so
	 * it never turns round and reaches unrelated siblings.
	 */
	public Result impact(String id, Direction direction, int depth) {
		Map<String, List<String>> paths = new LinkedHashMap<>();
		paths.put(id, List.of(id));
		Set<Edge> used = new LinkedHashSet<>();
		if (direction != Direction.UPSTREAM) walk(id, true, depth, paths, used);
		if (direction != Direction.DOWNSTREAM) walk(id, false, depth, paths, used);
		List<Node> reached = paths.keySet().stream().map(nodes::get).filter(n -> n != null).toList();
		return new Result(reached, List.copyOf(used), paths.values().stream().filter(p -> p.size() > 1).toList());
	}

	private void walk(String start, boolean dependents, int depth, Map<String, List<String>> paths, Set<Edge> used) {
		Map<String, List<Edge>> next = new HashMap<>();
		for (Edge e : edges) {
			String dependent = e.sourceDepends() ? e.source() : e.target();
			String needed = e.sourceDepends() ? e.target() : e.source();
			next.computeIfAbsent(dependents ? needed : dependent, k -> new ArrayList<>()).add(e);
		}
		Set<String> seen = new LinkedHashSet<>(Set.of(start));
		List<List<String>> frontier = List.of(List.of(start));
		for (int level = 0; level < depth && !frontier.isEmpty(); level++) {
			List<List<String>> following = new ArrayList<>();
			for (List<String> path : frontier) {
				String at = path.get(path.size() - 1);
				for (Edge e : next.getOrDefault(at, List.of())) {
					String other = e.source().equals(at) ? e.target() : e.source();
					used.add(e);
					if (!seen.add(other)) continue;
					List<String> longer = new ArrayList<>(path);
					longer.add(other);
					paths.putIfAbsent(other, longer);
					following.add(longer);
				}
			}
			frontier = following;
		}
	}
}
