package com.adia.sysmlv2.eval;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.Deadline;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.resolve.Resolver;
import com.adia.sysmlv2.resolve.Workspace;

/**
 * What the model states about a value besides the feature's own value: binding connectors, single
 * valued subsetting and reference subsetting, and asserted equalities. Each holds in one usage
 * context, so a feature is identified by its path of features from a namespace. Paths use the most
 * general redefined feature, so that it does not matter which redefinition names it.
 */
final class Bindings {
	/** A value some statement requires a feature to have, computed in the context it is stated in. */
	record Required(Expr expression, List<Element> context, boolean portion) {
	}

	/** Everything that is equal to one feature: its paths, and the values required of them. */
	record Group(List<List<Element>> paths, List<Required> required) {
	}

	/** An asserted constraint in one context, and the paths it speaks about. */
	record Assertion(Element element, List<Element> context) {
	}

	private final Map<List<Element>, List<Assertion>> assertions = new HashMap<>();
	/** Assertions that also read through calls or computed values, and what they can read that way. */
	private final Map<Assertion, Reach.Read> indirect = new LinkedHashMap<>();
	private final Reach reach;
	/** The paths in {@link #assertions} that name a whole structure. */
	private final Set<List<Element>> structures = new HashSet<>();
	/** For each path, the bindings and assertions that speak about something within it. */
	private final Map<List<Element>, Set<Element>> within = new HashMap<>();
	/** The paths each of those statements names. */
	private final Map<Element, Set<List<Element>>> named = new HashMap<>();
	/** The binding or assertion being collected. */
	private Element stating;

	private static final int MAX_NODES = 200_000;
	private static final int MAX_PATH = 30;

	private final Resolver resolver;
	private final SameFeatures same;
	private final Map<List<Element>, List<List<Element>>> equal = new HashMap<>();
	private final Map<List<Element>, List<Required>> required = new HashMap<>();
	/** Paths something is stated about that cannot be followed, with the reason. */
	private final Map<List<Element>, String> unknown = new HashMap<>();
	private final Map<Element, Boolean> relevant = new IdentityHashMap<>();
	private int nodes;
	/** Set when a search met an element it was already searching. */
	private boolean cut;
	private final Set<Element> searching = Collections.newSetFromMap(new IdentityHashMap<>());

	static Bindings of(Workspace workspace) {
		return workspace.derived(Bindings.class, Bindings::new);
	}

	private Bindings(Workspace workspace) {
		this.resolver = workspace.resolver;
		this.same = new SameFeatures(resolver);
		this.reach = new Reach(resolver, workspace.elements);
		if (workspace.elements.stream().noneMatch(this::states)) return;
		for (Element root : workspace.roots) namespace(root);
	}

	boolean isEmpty() {
		return equal.isEmpty() && required.isEmpty() && unknown.isEmpty() && nodes <= MAX_NODES;
	}

	boolean hasAssertions() {
		return !assertions.isEmpty() || !indirect.isEmpty();
	}

	/** The assertions that speak about a path, or about a structure that contains it. */
	List<Assertion> assertionsAbout(List<Element> path) {
		List<Assertion> found = new ArrayList<>(assertions.getOrDefault(path, List.of()));
		for (int i = path.size() - 1; i > 0; i--) {
			List<Element> prefix = path.subList(0, i);
			if (structures.contains(prefix)) found.addAll(assertions.get(prefix));
		}
		return found;
	}

	/** The assertions that can read one of these features through a call or a computed value. */
	List<Assertion> assertionsReaching(Set<Element> features) {
		return indirect.entrySet().stream()
				.filter(e -> e.getValue().unknown() || !Collections.disjoint(e.getValue().features(), features))
				.map(Map.Entry::getKey).toList();
	}

	/** The redefined feature that stands for all its redefinitions. */
	static Element canonical(Resolver resolver, Element feature) {
		Element current = feature;
		for (int i = 0; i < 100; i++) {
			List<Element> redefined = resolver.redefinedFeatures(current);
			if (redefined.isEmpty() || redefined.get(0).isLibrary) return current;
			current = redefined.get(0);
		}
		return current;
	}

	/** The statements about something within a path by none of the given elements. */
	List<Element> statementsWithin(List<Element> path, Set<Element> except) {
		return within.getOrDefault(path, Set.of()).stream()
				.filter(statement -> !except.contains(statement.owner)).toList();
	}

	Set<List<Element>> namedBy(Element statement) {
		return named.getOrDefault(statement, Set.of());
	}

	private void speaksAbout(List<Element> path) {
		if (stating != null) named.computeIfAbsent(stating, k -> new LinkedHashSet<>(2)).add(path);
		for (int i = 1; stating != null && i < path.size(); i++) {
			within.computeIfAbsent(List.copyOf(path.subList(0, i)), k -> new LinkedHashSet<>(1)).add(stating);
		}
	}

	/** True if the element itself states something about values within it. */
	boolean statesWithin(Element element) {
		return element.children.stream()
				.anyMatch(c -> states(c) || c.isFeature() && !c.isDefinition() && relevant(c));
	}

	/** Why nothing can be said about a path, or null. Covers the features that contain it. */
	String unknown(List<Element> path) {
		if (nodes > MAX_NODES) return "the structure is too large to follow its bindings";
		for (int i = path.size(); i > 0; i--) {
			String reason = unknown.get(path.subList(0, i));
			if (reason != null) return reason;
		}
		return null;
	}

	/** The group of a path, or null if nothing is stated about it. */
	Group group(List<Element> path) {
		Set<List<Element>> found = new LinkedHashSet<>();
		List<Required> values = new ArrayList<>();
		Deque<List<Element>> pending = new ArrayDeque<>();
		pending.add(path);
		found.add(path);
		while (!pending.isEmpty() && found.size() < 1000) {
			List<Element> next = pending.pop();
			values.addAll(required.getOrDefault(next, List.of()));
			// An equality between two structures also equates the features inside them.
			for (int i = next.size(); i > 0; i--) {
				for (List<Element> other : equal.getOrDefault(next.subList(0, i), List.of())) {
					List<Element> moved = new ArrayList<>(other);
					moved.addAll(next.subList(i, next.size()));
					if (moved.size() > MAX_PATH) throw new Undetermined("the bindings lead too deep to follow");
					if (found.add(moved)) pending.add(moved);
				}
			}
		}
		if (found.size() >= 1000) throw new Undetermined("too many features are bound together");
		return found.size() == 1 && values.isEmpty() ? null : new Group(List.copyOf(found), values);
	}

	/* ---- collecting ---- */

	private boolean states(Element e) {
		return switch (e.metaclass) {
			case "BindingConnectorAsUsage", "BindingConnector", "AssertConstraintUsage" -> true;
			default -> isAlias(e) || e.portionKind != null || e.isVariation;
		};
	}

	/** A feature that by subsetting or reference subsetting is the same as another. */
	private static boolean isAlias(Element e) {
		if (e.role != null && !e.role.equals("subject")) return false;
		if (e.specializes.isEmpty() && e.references.isEmpty() && e.chains.isEmpty()) return false;
		return switch (e.metaclass) {
			case "AttributeUsage", "ReferenceUsage", "Feature", "PartUsage", "ItemUsage" -> true;
			default -> false;
		};
	}

	static boolean single(Element e) {
		return e.multiplicity == null || e.multiplicity.text.equals("1") || e.multiplicity.text.equals("1..1");
	}

	private void namespace(Element namespace) {
		for (Element child : namespace.children) {
			if (child.isNamespaceOnly()) namespace(child);
			else {
				stated(child, List.of(), List.of());
				if (child.isFeature() || child.isDefinition()) {
					walk(List.of(canonical(resolver, child)), List.of(child), child);
				}
			}
		}
	}

	private void walk(List<Element> path, List<Element> actual, Element element) {
		if (nodes > MAX_NODES || !relevant(element)) return;
		if (path.size() > MAX_PATH) {
			unknown.put(path, "the structure is too deep to follow its bindings");
			return;
		}
		if (++nodes % 512 == 0) Deadline.check();
		List<Element> declared = new ArrayList<>();
		for (Element type : closure(element)) {
			for (Element child : type.children) {
				// The variants of an inherited variation are choices, not members.
				if (!"variant".equals(child.role) || type == element) declared.add(child);
			}
		}
		// A redefinition takes over what it redefines; unrelated ones are all followed.
		List<Element> members = resolver.unredefined(declared);
		for (Element member : members) {
			stated(member, path, actual);
			if (!member.isFeature() || member.isDefinition() || member.metaclass.startsWith("Metadata")) continue;
			List<Element> next = same.path(plus(path, canonical(resolver, member)));
			// A portion of an occurrence restates features for part of its life only.
			if (member.portionKind != null) portion(path, actual, member);
			if (!actual.contains(member)) walk(next, plus(actual, member), member);
			// What a structure states about itself is followed once; further down it is not known.
			else if (relevant(member)) unknown.put(next, "'" + member.name + "' contains itself");
		}
	}

	/** What holds during part of an occurrence's life must agree with what holds during all of it. */
	private void portion(List<Element> occurrence, List<Element> actual, Element portion) {
		for (Element child : portion.children) {
			if (child.isFeature() && child.value != null && !resolver.redefinedFeatures(child).isEmpty()) {
				require(same.path(plus(occurrence, canonical(resolver, child))),
						new Required(child.value.expr, plus(actual, portion), true));
			}
		}
	}

	private static List<Element> plus(List<Element> list, Element last) {
		List<Element> result = new ArrayList<>(list.size() + 1);
		result.addAll(list);
		result.add(last);
		return List.copyOf(result);
	}

	private Set<Element> closure(Element element) {
		Set<Element> result = new LinkedHashSet<>();
		List<Element> pending = new ArrayList<>(List.of(element));
		for (int i = 0; i < pending.size(); i++) {
			Element next = pending.get(i);
			if (next.isLibrary || !result.add(next)) continue;
			pending.addAll(resolver.generals(next));
		}
		return result;
	}

	/** Whether anything is stated within an element's structure. */
	private boolean relevant(Element element) {
		Boolean known = relevant.get(element);
		if (known != null) return known;
		if (!searching.add(element)) {
			cut = true;
			return false;
		}
		boolean outer = cut;
		cut = false;
		boolean found = closure(element).stream().flatMap(type -> type.children.stream())
				.anyMatch(c -> states(c) || c.isFeature() && !c.isDefinition() && relevant(c));
		searching.remove(element);
		// Nothing found is only final when no part of the search was skipped as already under way.
		if (found || !cut || searching.isEmpty()) relevant.put(element, found);
		cut |= outer;
		return found;
	}

	/** Records what one member of the context {@code path} states. */
	private void stated(Element member, List<Element> path, List<Element> actual) {
		stating = member;
		switch (member.metaclass) {
			case "BindingConnectorAsUsage", "BindingConnector" -> binding(member, path, actual);
			case "AssertConstraintUsage" -> {
				if (!member.isNegated && member.expression != null) equalities(member.expression, path, actual);
				if (member.role == null && !isJudged(member.owner)) asserted(member, path, actual);
			}
			default -> {
				if (isAlias(member)) alias(member, path, actual);
			}
		}
	}

	/** The constraints of a requirement or case are judged as its own. */
	private static boolean isJudged(Element owner) {
		return owner != null && (owner.metaclass.contains("Requirement") || owner.metaclass.contains("Case")
				|| owner.metaclass.startsWith("Concern") || owner.metaclass.startsWith("Viewpoint"));
	}

	/** Indexes an assertion by every path its expressions, and those it takes over, speak about. */
	private void asserted(Element assertion, List<Element> path, List<Element> actual) {
		Set<Element> own = closure(assertion);
		List<Element> within = plus(actual, assertion);
		List<Expr> expressions = new ArrayList<>();
		List<Element> pending = new ArrayList<>(own);
		for (int i = 0; i < pending.size(); i++) {
			Element e = pending.get(i);
			if (e.expression != null) expressions.add(e.expression);
			if (e.value != null) expressions.add(e.value.expr);
			pending.addAll(e.children);
		}
		Assertion stated = new Assertion(assertion, actual);
		Set<List<Element>> about = new LinkedHashSet<>();
		for (int i = 0; i < expressions.size(); i++) {
			Expr x = expressions.get(i);
			expressions.addAll(x.args);
			if (x.kind != Expr.Kind.NAME || x.ref.target == null) continue;
			Element target = x.ref.target;
			if (!target.isFeature() || target.isLibrary || own.contains(target.owner)) continue;
			List<Element> named = end(x.ref, plus(path, assertion), within);
			if (named == null) continue;
			about.add(named);
			if (target.metaclass.startsWith("Part") || target.metaclass.startsWith("Item")) structures.add(named);
		}
		about.forEach(this::speaksAbout);
		about.forEach(named -> assertions.computeIfAbsent(named, k -> new ArrayList<>(1)).add(stated));
		Reach.Read read = reach.from(assertion);
		if (read.indirect() || read.unknown()) indirect.put(stated, read);
	}

	private void binding(Element binding, List<Element> path, List<Element> actual) {
		List<Ref> ends = binding.ends.stream().map(end -> end.ref).filter(ref -> ref != null).toList();
		if (ends.size() != 2) return;
		List<Element> a = end(ends.get(0), path, actual);
		List<Element> b = end(ends.get(1), path, actual);
		if (a != null && b != null) equate(a, b);
		else if (a != null) unknown.put(a, "'" + ends.get(1).text + "' is not resolved");
		else if (b != null) unknown.put(b, "'" + ends.get(0).text + "' is not resolved");
	}

	private void alias(Element member, List<Element> path, List<Element> actual) {
		for (List<Ref> refs : List.of(member.specializes, member.references, member.chains)) {
			for (Ref ref : refs) {
				Element target = ref.target;
				// Subsetting a many-valued feature only says the member is one of its values.
				if (target == null || target.isLibrary || "variant".equals(target.role) || !target.isFeature() || !single(target) || !single(member)
						|| target.isAbstract || target.isVariation
						|| member.isEnd && refs != member.references) continue;
				List<Element> other = end(ref, path, actual);
				if (other != null) equate(same.path(plus(path, canonical(resolver, member))), other);
			}
		}
	}

	private void equalities(Expr x, List<Element> path, List<Element> actual) {
		if (x.kind != Expr.Kind.BINARY) return;
		if (x.op.equals("and") || x.op.equals("&")) {
			x.args.forEach(arg -> equalities(arg, path, actual));
			return;
		}
		if (!x.op.equals("==") && !x.op.equals("===")) return;
		List<Element> left = feature(x.args.get(0), path, actual);
		List<Element> right = feature(x.args.get(1), path, actual);
		if (left != null && right != null) equate(left, right);
		else if (left != null) require(left, new Required(x.args.get(1), actual, false));
		else if (right != null) require(right, new Required(x.args.get(0), actual, false));
	}

	/** The path an expression names, or null if it is not the name of a feature. */
	private List<Element> feature(Expr x, List<Element> path, List<Element> actual) {
		if (x.kind != Expr.Kind.NAME || x.ref.target == null) return null;
		Element target = x.ref.target;
		boolean literal = target.owner != null && target.owner.metaclass.equals("EnumerationDefinition");
		return target.isFeature() && !target.isLibrary && !literal ? end(x.ref, path, actual) : null;
	}

	/** The path a reference stands for when written in the context {@code path}. */
	private List<Element> end(Ref ref, List<Element> path, List<Element> actual) {
		List<Element> steps = new ArrayList<>(2);
		for (int i = 0; i < ref.segments.size(); i++) {
			boolean last = i + 1 == ref.segments.size() || ref.segments.get(i + 1).chained;
			if (!last) continue;
			Element target = ref.segments.get(i).target;
			if (target == null) return null;
			steps.add(target);
		}
		if (steps.isEmpty()) return null;
		Element owner = steps.get(0).owner;
		List<Element> result = new ArrayList<>();
		if (owner != null && !owner.isNamespaceOnly()) {
			int depth = actual.size();
			while (depth > 0 && actual.get(depth - 1) != owner && !resolver.conforms(actual.get(depth - 1), owner)) depth--;
			if (depth > 0) result.addAll(path.subList(0, depth));
			else result.add(canonical(resolver, owner));
		}
		steps.forEach(step -> result.add(canonical(resolver, step)));
		return same.path(result);
	}

	private void equate(List<Element> a, List<Element> b) {
		if (a.equals(b)) return;
		speaksAbout(a);
		speaksAbout(b);
		equal.computeIfAbsent(a, k -> new ArrayList<>(1)).add(b);
		equal.computeIfAbsent(b, k -> new ArrayList<>(1)).add(a);
	}

	private void require(List<Element> path, Required value) {
		speaksAbout(path);
		required.computeIfAbsent(path, k -> new ArrayList<>(1)).add(value);
	}
}
