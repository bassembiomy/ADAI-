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
	record Candidates(List<Object> values, String unclaimed, Conflict conflict) {
		static final Candidates NONE = new Candidates(List.of(), null);

		Candidates(List<Object> values, String unclaimed) {
			this(values, unclaimed, null);
		}

		static Candidates of(Object value) {
			return new Candidates(List.of(value), null);
		}
	}

	/**
	 * A fixed subject that is not what 'satisfy' names. Fixed by the case, what the case tests can
	 * still show a violation; fixed by the requirement itself, nothing is decided.
	 */
	record Conflict(String message, boolean ofCase) {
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
		if (subject == null) return Candidates.NONE;
		Set<Element> targets = new LinkedHashSet<>();
		targets.add(requirement);
		requirement.references.forEach(r -> targets.add(r.target));
		Set<Satisfier> found = new LinkedHashSet<>();
		String missing = null;
		for (Element target : targets) {
			if (missing == null) missing = broken.get(target);
			found.addAll(satisfiers.getOrDefault(target, List.of()));
		}
		Element own = evaluator.valued(subject);
		Element stated = caseSubject == null ? null : evaluator.valued(caseSubject);
		Conflict conflict = conflict(subject, own, caseSubject, stated, found);
		Candidates judged = judgedOn(subject, caseSubject, own, stated, found, missing);
		String claimedElsewhere = judged.unclaimed() == null ? null : groupHint(targets);
		return new Candidates(Bindings.single(subject) ? members(judged.values()) : judged.values(),
				claimedElsewhere == null ? judged.unclaimed() : judged.unclaimed() + claimedElsewhere,
				conflict != null ? conflict : judged.conflict());
	}

	/** A case subject that stands for several parts is judged on each of them. */
	private static List<Object> members(List<Object> values) {
		List<Object> result = new ArrayList<>();
		for (Object value : values) {
			if (value instanceof List<?> list && !list.isEmpty()) result.addAll(list);
			else result.add(value);
		}
		return result;
	}

	private String groupHint(Set<Element> targets) {
		for (Element target : targets) {
			for (Element group = target == null ? null : target.owner; group != null; group = group.owner) {
				if (satisfiers.containsKey(group)) {
					return " ('satisfy' claims the group '" + group.name + "', not its member: claim the member, or "
							+ "verify the group)";
				}
			}
		}
		return null;
	}

	private Candidates judgedOn(Element subject, Element caseSubject, Element own, Element stated,
			Set<Satisfier> found, String missing) {
		// A default only holds while nothing else says what the subject is.
		boolean replaceable = !found.isEmpty() || missing != null;
		if (own != null && !(isDefault(own) && replaceable)) return Candidates.NONE;
		List<Element> types = List.of();
		if (caseSubject != null) {
			if (stated != null && !(isDefault(stated) && replaceable)) {
				return Candidates.of(attempt(() -> evaluator.statedValue(caseSubject, stated,
						evaluator.instance(stated.owner), String.valueOf(caseSubject.name))));
			}
			Ref several = stated == null ? Occurrences.memberOfMany(caseSubject) : null;
			if (several != null) return everyMember(several, caseSubject);
			if (stated == null && isSpecific(caseSubject)) {
				return Candidates.of(attempt(() -> evaluator.instance(caseSubject)));
			}
			types = occurrences.typesOf(caseSubject);
		}
		boolean typedByCase = !types.isEmpty();
		if (!typedByCase) types = occurrences.typesOf(subject);
		if (missing != null) {
			return Candidates.of(new Undetermined("the satisfier '" + missing + "' is not resolved"));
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
			// A subject that says itself what it stands for must hold there too, unless it only names a
			// collection or generalization that every satisfier belongs to.
			if (alias && !allWithin(found, aliases(subject))) values.add(null);
			Conflict wrongType = foreign == null || typedByCase && !isWrongFor(subject, found) ? null
					: new Conflict("'" + foreign + "' named by 'satisfy' is not a '" + types.get(0).name + "'", true);
			return new Candidates(values, null, wrongType);
		}
		Ref many = Occurrences.memberOfMany(subject);
		if (many != null) return everyMember(many, subject);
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

	private Candidates everyMember(Ref many, Element subject) {
		List<Object> members = occurrences.of(many, subject.owner, Occurrences.steps(many));
		return members.isEmpty() ? Candidates.of(new Undetermined("'" + many.text + "' has no members"))
				: new Candidates(members, null);
	}

	private boolean allWithin(Set<Satisfier> found, List<Ref> aliases) {
		return !aliases.isEmpty() && aliases.stream()
				.filter(a -> !Bindings.single(a.target) || a.target.isAbstract)
				.count() == aliases.size()
				&& found.stream().allMatch(s -> aliases.stream()
						.allMatch(a -> evaluator.resolver.conforms(s.element(), a.target)));
	}

	/** Whether some satisfier is not even what the requirement itself asks for. */
	private boolean isWrongFor(Element subject, Set<Satisfier> found) {
		List<Element> required = occurrences.typesOf(subject);
		return found.stream().map(Satisfier::element).anyMatch(by -> !by.types.isEmpty()
				&& !required.stream().allMatch(type -> evaluator.resolver.conforms(by, type)));
	}

	private static boolean isDefault(Element valued) {
		return valued.value.kind.equals("default");
	}

	/**
	 * Why a subject that the requirement or the case fixes cannot also be every satisfier that
	 * 'satisfy' names, or null. Judging only the fixed one would leave the others unproven.
	 */
	private Conflict conflict(Element subject, Element own, Element caseSubject, Element stated,
			Set<Satisfier> found) {
		if (found.isEmpty()) return null;
		Element holder = own != null && !isDefault(own) || !aliases(subject).isEmpty() ? subject : caseSubject;
		if (holder == null) return null;
		Element value = holder == subject ? own : stated;
		boolean valued = value != null && !isDefault(value);
		List<Ref> aliases = valued ? List.of() : aliases(holder);
		if (!valued && aliases.isEmpty()) return null;
		List<Object> fixed = new ArrayList<>();
		try {
			if (valued) {
				Object result = evaluator.raw(value.value.expr, evaluator.instance(value.owner), Map.of());
				if (result instanceof List<?> list) fixed.addAll(list);
				else fixed.add(result);
			}
			for (Ref alias : aliases) {
				fixed.addAll(occurrences.of(alias, holder.owner, Occurrences.steps(alias)));
			}
		} catch (Undetermined e) {
			fixed.add(e);
		}
		for (Satisfier satisfier : found) {
			Element by = satisfier.element();
			// What subsets or specializes the named feature is one of it.
			if (aliases.stream().anyMatch(a -> evaluator.resolver.conforms(by, a.target))) {
				continue;
			}
			try {
				List<Object> claimed = satisfier.by() == null ? occurrences.of(by)
						: occurrences.of(satisfier.by(), satisfier.satisfy().owner, Occurrences.steps(satisfier.by()));
				if (claimed.stream().allMatch(c -> fixed.stream().anyMatch(f -> evaluator.isSame(c, f)))) continue;
			} catch (Undetermined e) {
				// Whether it is the same cannot be told.
			}
			return new Conflict("the subject is fixed to '" + name(fixed, holder) + "' but 'satisfy' names '"
					+ (satisfier.by() == null ? by.name : satisfier.by().text) + "'", holder != subject);
		}
		return null;
	}

	/** The references by which a subject says which existing element it is. */
	private static List<Ref> aliases(Element subject) {
		List<Ref> result = new ArrayList<>();
		for (List<Ref> refs : List.of(subject.specializes, subject.references)) {
			refs.stream().filter(r -> r.target != null && !r.target.isLibrary && r.target.isFeature()
					&& !"subject".equals(r.target.role)).forEach(result::add);
		}
		return result;
	}

	private static String name(List<Object> fixed, Element holder) {
		return fixed.size() == 1 && fixed.get(0) instanceof Instance i ? i.element.name : holder.name;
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
