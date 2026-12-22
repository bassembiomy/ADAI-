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
	/** A 'satisfy' and the satisfier it names; no reference means the element that owns it. */
	private record Satisfier(Element satisfy, Ref by) {
		Element element() {
			return by == null ? satisfy.owner : by.target;
		}
	}

	/**
	 * What to judge on, one evaluation each. {@code unclaimed} is set when nothing claims to satisfy
	 * the requirement and the values are therefore every use of the subject's type.
	 */
	record Candidates(List<Object> values, String unclaimed) {
		static final Candidates NONE = new Candidates(List.of(), null);

		static Candidates of(Object value) {
			return new Candidates(List.of(value), null);
		}
	}

	private final Occurrences occurrences;
	private final Map<Element, List<Satisfier>> satisfiers = new IdentityHashMap<>();
	/** Requirements some 'satisfy' of which names a satisfier that cannot be found. */
	private final Map<Element, String> broken = new HashMap<>();

	SubjectBinding(Evaluator evaluator, Occurrences occurrences, Function<Element, Set<Element>> closure,
			Collection<Element> elements) {
		this.evaluator = evaluator;
		this.occurrences = occurrences;
		this.closure = closure;
		for (Element e : elements) index(e);
	}

	private void index(Element e) {
		if (!e.metaclass.equals("SatisfyRequirementUsage") || e.isNegated) return;
		Ref named = null;
		String unresolved = null;
		for (Element.End end : e.ends) {
			if (!end.role.equals("by") || end.ref == null) continue;
			if (end.ref.target == null) unresolved = end.ref.text;
			else named = end.ref;
		}
		Satisfier by = named != null ? new Satisfier(e, named)
				: unresolved == null && e.owner != null && !e.owner.isNamespaceOnly() ? new Satisfier(e, null) : null;
		for (Element target : ModelEvaluator.satisfied(e)) {
			if (by != null) satisfiers.computeIfAbsent(target, k -> new ArrayList<>(1)).add(by);
			if (unresolved != null) broken.put(target, unresolved);
		}
	}

	/**
	 * The values to judge the requirement on. None when nothing outside the requirement says what is
	 * tested. An {@link Undetermined} entry stands for a value that cannot be computed: it must not be
	 * replaced by the declared defaults.
	 */
	Candidates candidates(Element requirement, Element subject, Element caseSubject) {
		if (subject == null || evaluator.valued(subject) != null) return Candidates.NONE;
		List<Element> types = List.of();
		if (caseSubject != null) {
			Element valued = evaluator.valued(caseSubject);
			if (valued != null) {
				return Candidates.of(
						attempt(() -> evaluator.raw(valued.value.expr, evaluator.instance(valued.owner), Map.of())));
			}
			if (isSpecific(caseSubject)) return Candidates.of(attempt(() -> evaluator.instance(caseSubject)));
			types = occurrences.typesOf(caseSubject);
		}
		boolean typedByCase = !types.isEmpty();
		if (!typedByCase) types = occurrences.typesOf(subject);
		Set<Element> targets = new LinkedHashSet<>();
		targets.add(requirement);
		requirement.references.forEach(r -> targets.add(r.target));
		Set<Satisfier> found = new LinkedHashSet<>();
		for (Element target : targets) {
			String missing = broken.get(target);
			if (missing != null) {
				return Candidates.of(new Undetermined("the satisfier '" + missing + "' is not resolved"));
			}
			found.addAll(satisfiers.getOrDefault(target, List.of()));
		}
		List<Object> values = new ArrayList<>();
		String foreign = null;
		for (Satisfier satisfier : found) {
			Element by = satisfier.element();
			boolean conforms = types.stream().allMatch(type -> evaluator.resolver.conforms(by, type));
			// A part without a type of its own may be meant to be one, and is judged as claimed.
			if (!conforms && (typedByCase || !by.types.isEmpty())) {
				foreign = by.name;
				continue;
			}
			try {
				evaluator.requireUnwritten(by);
				List<Object> those = satisfier.by() == null ? occurrences.of(by)
						: occurrences.of(satisfier.by(), satisfier.satisfy().owner, Occurrences.steps(satisfier.by()));
				if (those.isEmpty()) those = List.of(new Undetermined("'" + by.name + "' has no occurrence"));
				values.addAll(those);
			} catch (Undetermined e) {
				values.add(e);
			}
		}
		boolean alias = !(subject.specializes.isEmpty() && subject.references.isEmpty());
		if (!values.isEmpty()) {
			// A subject that says itself what it stands for must hold there too.
			if (alias) values.add(null);
			return new Candidates(values, null);
		}
		Ref many = Occurrences.memberOfMany(subject);
		if (many != null) {
			List<Object> members = occurrences.of(many, subject.owner, Occurrences.steps(many));
			return members.isEmpty() ? Candidates.of(new Undetermined("'" + many.text + "' has no members"))
					: new Candidates(members, null);
		}
		if (!alias && !isSpecific(subject)) {
			List<Object> uses = occurrences.ofUses(types);
			if (uses.isEmpty() && occurrences.hasUses(types)) {
				return Candidates.of(new Undetermined("the uses of the subject's type have no occurrence"));
			}
			if (!uses.isEmpty()) {
				return new Candidates(uses, "no design element is claimed to satisfy the requirement"
						+ (foreign == null ? "" : " ('" + foreign + "' named by 'satisfy' is of another type)"));
			}
		}
		return typedByCase ? Candidates.of(attempt(() -> evaluator.instance(caseSubject))) : Candidates.NONE;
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
}
