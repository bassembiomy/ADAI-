package com.adia.sysmlv2.eval;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;

/**
 * Decides what a requirement is judged on. A subject without a value of its own is, in this order:
 * the value of the case subject; what the case subject subsets or specifies itself; an instance of
 * the case subject's type if no satisfying element conforms to it; else every satisfying element.
 */
final class SubjectBinding {
	private final Evaluator evaluator;
	private final Function<Element, Set<Element>> closure;
	private final Map<Element, List<Element>> satisfiers = new IdentityHashMap<>();
	/** Requirements some 'satisfy' of which names a satisfier that cannot be found. */
	private final Map<Element, String> broken = new HashMap<>();

	SubjectBinding(Evaluator evaluator, Function<Element, Set<Element>> closure, Collection<Element> elements) {
		this.evaluator = evaluator;
		this.closure = closure;
		for (Element e : elements) index(e);
	}

	private void index(Element e) {
		if (!e.metaclass.equals("SatisfyRequirementUsage") || e.isNegated) return;
		Element by = null;
		String unresolved = null;
		for (Element.End end : e.ends) {
			if (!end.role.equals("by") || end.ref == null) continue;
			if (end.ref.target == null) unresolved = end.ref.text;
			by = end.ref.target;
		}
		if (by == null && unresolved == null && e.owner != null && !e.owner.isNamespaceOnly()) by = e.owner;
		List<Element> targets = new ArrayList<>(e.references.stream().map(r -> r.target).toList());
		if (targets.isEmpty()) targets.add(e);
		for (Element target : targets) {
			if (by != null) satisfiers.computeIfAbsent(target, k -> new ArrayList<>(1)).add(by);
			if (unresolved != null) broken.put(target, unresolved);
		}
	}

	/**
	 * The values to judge the requirement on, one evaluation each. Empty when nothing outside the
	 * requirement says what is tested. An {@link Undetermined} entry stands for a value that cannot
	 * be computed: it must not be replaced by the declared defaults.
	 */
	List<Object> candidates(Element requirement, Element subject, Element caseSubject) {
		if (subject == null || evaluator.valued(subject) != null) return List.of();
		List<Element> types = List.of();
		if (caseSubject != null) {
			Element valued = evaluator.valued(caseSubject);
			if (valued != null) {
				return List.of(attempt(() -> evaluator.raw(valued.value.expr, evaluator.instance(valued.owner), Map.of())));
			}
			if (isSpecific(caseSubject)) return List.of(attempt(() -> evaluator.instance(caseSubject)));
			types = declaredTypes(caseSubject);
		}
		Set<Element> targets = new LinkedHashSet<>();
		targets.add(requirement);
		requirement.references.forEach(r -> targets.add(r.target));
		Set<Element> found = new LinkedHashSet<>();
		for (Element target : targets) {
			String missing = broken.get(target);
			if (missing != null) return List.of(new Undetermined("the satisfier '" + missing + "' is not resolved"));
			found.addAll(satisfiers.getOrDefault(target, List.of()));
		}
		List<Object> values = new ArrayList<>();
		for (Element by : found) {
			boolean conforms = types.stream().allMatch(type -> evaluator.resolver.conforms(by, type));
			if (!conforms) continue;
			values.add(attempt(() -> {
				evaluator.requireUnwritten(by);
				return by.value != null ? evaluator.raw(by.value.expr, evaluator.instance(by.owner), Map.of())
						: evaluator.instance(by);
			}));
		}
		if (values.isEmpty() && !types.isEmpty()) return List.of(attempt(() -> evaluator.instance(caseSubject)));
		return values;
	}

	private static Object attempt(java.util.function.Supplier<Object> value) {
		try {
			return value.get();
		} catch (Undetermined e) {
			return e;
		}
	}

	/** True if the case subject says more than its type: it subsets something or has its own features. */
	private boolean isSpecific(Element caseSubject) {
		for (Element type : closure.apply(caseSubject)) {
			if (type.isDefinition()) continue;
			if (type.children.stream().anyMatch(c -> c.isFeature() && !c.metaclass.startsWith("Metadata"))) return true;
			for (List<Ref> refs : List.of(type.specializes, type.references)) {
				if (refs.stream().anyMatch(r -> r.target != null && !r.target.isLibrary
						&& !"subject".equals(r.target.role))) return true;
			}
		}
		return false;
	}

	private List<Element> declaredTypes(Element caseSubject) {
		List<Element> result = new ArrayList<>();
		for (Element type : closure.apply(caseSubject)) {
			if (type.isDefinition()) continue;
			for (Ref ref : type.types) {
				if (ref.target != null && !ref.target.isLibrary) result.add(ref.target);
			}
		}
		return result;
	}
}
