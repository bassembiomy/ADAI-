package com.adia.sysmlv2.eval;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.resolve.Resolver;

/** Decides requirements, constraints, cases and asserted constraints of parts. */
public final class ModelEvaluator {
	private final Resolver resolver;
	private final Evaluator evaluator;
	/** All user elements, searched for 'satisfy' relationships. */
	private final List<Element> elements;

	public ModelEvaluator(Resolver resolver, List<Element> elements, Map<String, Object> overrides) {
		this.resolver = resolver;
		this.evaluator = new Evaluator(resolver, overrides);
		this.elements = elements;
	}

	public Evaluation evaluate(Element target) {
		if (isRequirement(target)) return requirement(target, evaluator.instance(target), null);
		if (target.metaclass.contains("Constraint")) return constraintElement(target);
		if (target.metaclass.startsWith("AnalysisCase")) return analysis(target);
		if (target.metaclass.contains("Case")) return caseElement(target);
		return assertions(target);
	}

	/** Evaluates a linked free expression in the context of an element. */
	public Object expression(Element context, Expr expression) {
		return evaluator.evaluate(expression, evaluator.instance(context));
	}

	private static boolean isRequirement(Element e) {
		return e.metaclass.contains("Requirement") || e.metaclass.startsWith("Concern")
				|| e.metaclass.startsWith("Viewpoint");
	}

	private Evaluation constraintElement(Element target) {
		Evaluation.Constraint result = constraint(target, evaluator.instance(target), target.role);
		return new Evaluation(result.result(), List.of(result), result.message());
	}

	/** A case holds when all the requirements it verifies hold. */
	private Evaluation caseElement(Element target) {
		List<Evaluation.Constraint> results = new ArrayList<>();
		List<Verdict> verdicts = new ArrayList<>();
		for (Element verify : verifications(target)) {
			Evaluation evaluation = verification(verify, target);
			verdicts.add(evaluation.verdict());
			results.addAll(evaluation.constraints());
		}
		String message = verdicts.isEmpty() ? "the case verifies no requirement" : null;
		return new Evaluation(Verdict.all(verdicts), results, message);
	}

	/** An analysis case also has a result value; its verdict comes from the requirements it verifies. */
	private Evaluation analysis(Element target) {
		Evaluation verified = caseElement(target);
		Evaluation.Result result;
		Verdict verdict = verified.verdict();
		try {
			Element study = resolver.find("TradeStudies::TradeStudy");
			Object value;
			if (study != null && resolver.conforms(target, study)) {
				value = tradeStudy(target);
				// The selected alternative meets the study's objective by the way it is selected.
				if (verified.constraints().isEmpty()) verdict = Verdict.TRUE;
			} else {
				value = returned(target);
			}
			result = new Evaluation.Result(Values.json(value), Values.unit(value), null);
		} catch (Undetermined e) {
			result = new Evaluation.Result(null, null, e.getMessage());
		}
		String message = verified.constraints().isEmpty() ? null : verified.message();
		return new Evaluation(verdict, verified.constraints(), message, result);
	}

	/** The value of the nearest return parameter or result expression. */
	private Object returned(Element target) {
		Instance instance = evaluator.instance(target);
		for (Element type : closure(target)) {
			if (type.expression != null) return evaluator.evaluate(type.expression, instance);
			for (Element child : type.children) {
				if ("return".equals(child.role)) {
					return evaluator.feature(evaluator.effective(target, child), instance);
				}
			}
		}
		throw new Undetermined("the analysis case has no result");
	}

	/** Evaluates every alternative and picks the best one the objective asks for; the first wins a tie. */
	private Object tradeStudy(Element target) {
		Element subject = subject(target);
		Element function = named(target, "evaluationFunction");
		if (subject == null || evaluator.valued(subject) == null || function == null) {
			throw new Undetermined("a trade study needs its alternatives and an evaluation function");
		}
		boolean maximize = objectiveIs(target, "TradeStudies::MaximizeObjective");
		if (!maximize && !objectiveIs(target, "TradeStudies::MinimizeObjective")) {
			throw new Undetermined("the trade study objective is neither MaximizeObjective nor MinimizeObjective");
		}
		Instance instance = evaluator.instance(target);
		Object alternatives = evaluator.feature(evaluator.effective(target, subject), instance);
		Object best = null;
		double bestScore = 0;
		Dimension dimension = null;
		for (Object alternative : alternatives instanceof List<?> list ? list : List.of(alternatives)) {
			Quantity score = Operators.number(evaluator.apply(function, List.of(alternative), instance));
			if (dimension != null && !dimension.equals(score.dimension())) {
				throw new Undetermined("the alternatives are scored in different dimensions");
			}
			dimension = score.dimension();
			if (best == null || (maximize ? score.value() > bestScore : score.value() < bestScore)) {
				best = alternative;
				bestScore = score.value();
			}
		}
		if (best == null) throw new Undetermined("there are no alternatives");
		return best;
	}

	private Element named(Element target, String name) {
		for (Element type : closure(target)) {
			for (Element child : type.children) {
				if (name.equals(child.name)) return child;
			}
		}
		return null;
	}

	private boolean objectiveIs(Element target, String definition) {
		Element wanted = resolver.find(definition);
		if (wanted == null) return false;
		return closure(target).stream().flatMap(type -> type.children.stream())
				.anyMatch(c -> "objective".equals(c.role) && resolver.conforms(c, wanted));
	}

	/** The 'verify' usages of a case's objective, including inherited objectives. */
	public List<Element> verifications(Element caseElement) {
		List<Element> result = new ArrayList<>();
		for (Element type : closure(caseElement)) {
			for (Element child : type.children) {
				if (!"objective".equals(child.role)) continue;
				for (Element inner : closure(child)) {
					inner.children.stream().filter(c -> "verify".equals(c.role)).forEach(result::add);
				}
			}
		}
		return result;
	}

	/** The element and its user generals. */
	private Set<Element> closure(Element element) {
		Set<Element> result = new LinkedHashSet<>();
		List<Element> pending = new ArrayList<>();
		pending.add(element);
		for (int i = 0; i < pending.size(); i++) {
			Element next = pending.get(i);
			if (next.isLibrary || !result.add(next)) continue;
			pending.addAll(resolver.generals(next));
		}
		return result;
	}

	/** Evaluates one 'verify' usage in the context of its case. */
	public Evaluation verification(Element verify, Element caseElement) {
		return requirement(verify, evaluator.instance(verify), subject(caseElement));
	}

	/* ---- requirements ---- */

	private Evaluation requirement(Element requirement, Instance instance, Element caseSubject) {
		bindSubject(requirement, instance, caseSubject);
		List<Evaluation.Constraint> results = new ArrayList<>();
		gather(requirement, instance, results, new HashSet<>());
		List<Verdict> required = new ArrayList<>();
		String message = null;
		boolean assumed = true;
		for (Evaluation.Constraint c : results) {
			if ("assume".equals(c.role())) {
				if (c.result() != Verdict.TRUE) {
					assumed = false;
					message = c.result() == Verdict.FALSE ? "an assumption does not hold: " + c.text()
							: "an assumption cannot be decided: " + c.text();
				}
			} else {
				required.add(c.result());
			}
		}
		if (required.isEmpty()) message = "the requirement has no constraint";
		Verdict verdict = assumed ? Verdict.all(required) : Verdict.UNDETERMINED;
		return new Evaluation(verdict, results, message);
	}

	/**
	 * A subject without a value of its own is the case's subject value or, failing that, the one
	 * element asserted to satisfy the requirement.
	 */
	private void bindSubject(Element requirement, Instance instance, Element caseSubject) {
		Element subject = subject(requirement);
		if (subject == null || evaluator.valued(subject) != null) return;
		try {
			Element source = caseSubject == null ? null : evaluator.valued(caseSubject);
			if (source != null) {
				instance.bound.put(subject, evaluator.evaluate(source.value.expr, evaluator.instance(source.owner)));
				return;
			}
			List<Element> satisfiers = satisfiers(requirement);
			if (satisfiers.size() != 1) return;
			Element by = satisfiers.get(0);
			instance.bound.put(subject, by.value != null
					? evaluator.evaluate(by.value.expr, evaluator.instance(by.owner)) : evaluator.instance(by));
		} catch (Undetermined e) {
			// Left unbound: the constraints that need the subject report why they are undetermined.
		}
	}

	private List<Element> satisfiers(Element requirement) {
		Set<Element> targets = new HashSet<>();
		targets.add(requirement);
		requirement.references.forEach(r -> targets.add(r.target));
		List<Element> result = new ArrayList<>();
		for (Element e : elements) {
			if (!e.metaclass.equals("SatisfyRequirementUsage") || e.isNegated
					|| e.references.stream().noneMatch(r -> targets.contains(r.target))) continue;
			for (Element.End end : e.ends) {
				if (end.role.equals("by") && end.ref.target != null) result.add(end.ref.target);
			}
		}
		return result;
	}

	private Element subject(Element element) {
		for (Element type : closure(element)) {
			for (Element child : type.children) {
				if ("subject".equals(child.role)) return child;
			}
		}
		return null;
	}

	/** Collects assumed and required constraints, nested and referenced requirements included. */
	private void gather(Element requirement, Instance instance, List<Evaluation.Constraint> results,
			Set<Element> visited) {
		if (!visited.add(requirement) || visited.size() > 100) return;
		List<Element> members = new ArrayList<>();
		for (Element type : closure(requirement)) {
			for (Element child : type.children) {
				if (members.stream().noneMatch(m -> resolver.redefinesOrIs(m, child))) members.add(child);
			}
		}
		for (Element member : members) {
			boolean nested = member.metaclass.equals("RequirementUsage") && member.role == null;
			boolean stated = "assume".equals(member.role) || "require".equals(member.role)
					|| member.metaclass.equals("AssertConstraintUsage");
			if (!nested && !stated) continue;
			Element referenced = member.references.isEmpty() ? null : member.references.get(0).target;
			Instance own = new Instance(member, instance, instance.path);
			if (referenced != null && isRequirement(referenced)) {
				gather(referenced, evaluator.instance(referenced), results, visited);
			} else if (nested || isRequirement(member)) {
				gather(member, own, results, visited);
			} else {
				results.add(constraint(member, own, "assume".equals(member.role) ? "assume" : "require"));
			}
		}
	}

	/* ---- constraints ---- */

	private Evaluation.Constraint constraint(Element element, Instance instance, String role) {
		Element stated = stated(element, 0);
		if (stated == null) {
			return new Evaluation.Constraint(element.id, "", role, Verdict.UNDETERMINED, List.of(),
					"the constraint has no expression");
		}
		Expr x = stated.expression;
		String text = stated.file.text.substring(x.start, x.end);
		List<Evaluation.Operand> operands = new ArrayList<>();
		operands(x, instance, operands);
		Verdict verdict;
		String message = null;
		try {
			boolean holds = Evaluator.truth(evaluator.evaluate(x, instance));
			verdict = holds != element.isNegated ? Verdict.TRUE : Verdict.FALSE;
		} catch (Undetermined e) {
			verdict = Verdict.UNDETERMINED;
			message = e.getMessage();
		}
		return new Evaluation.Constraint(element.id, text, role, verdict, operands, message);
	}

	/** The element, or the constraint it specializes or references, that states an expression. */
	private Element stated(Element element, int level) {
		if (element.expression != null) return element;
		if (level > 10) return null;
		for (Element general : resolver.generals(element)) {
			Element found = general.isLibrary ? null : stated(general, level + 1);
			if (found != null) return found;
		}
		return null;
	}

	private void operands(Expr x, Instance instance, List<Evaluation.Operand> into) {
		if (x.kind == Expr.Kind.NAME) {
			if (into.stream().anyMatch(o -> o.name().equals(x.ref.text))) return;
			try {
				Object value = evaluator.evaluate(x, instance);
				if (value instanceof Instance) return;
				into.add(new Evaluation.Operand(x.ref.text, Values.json(value), Values.unit(value)));
			} catch (Undetermined e) {
				into.add(new Evaluation.Operand(x.ref.text, null, null));
			}
			return;
		}
		// The unit of a quantity is not an operand of the constraint.
		int count = x.kind == Expr.Kind.QUANTITY ? 1 : x.args.size();
		for (int i = 0; i < count; i++) operands(x.args.get(i), instance, into);
	}

	/* ---- parts ---- */

	/** An element is false if a constraint it asserts, or one of its composite parts asserts, is false. */
	private Evaluation assertions(Element target) {
		List<Evaluation.Constraint> results = new ArrayList<>();
		assertions(target, evaluator.instance(target), results, new HashSet<>(), 0);
		String message = results.isEmpty() ? "no constraint is asserted" : null;
		return new Evaluation(Verdict.all(results.stream().map(Evaluation.Constraint::result).toList()), results,
				message);
	}

	private void assertions(Element element, Instance instance, List<Evaluation.Constraint> results,
			Set<Element> path, int level) {
		if (level > 6 || results.size() > 500) return;
		List<Element> members = new ArrayList<>();
		for (Element type : closure(element)) {
			for (Element child : type.children) {
				if (members.stream().noneMatch(m -> resolver.redefinesOrIs(m, child))) members.add(child);
			}
		}
		for (Element member : members) {
			if (member.metaclass.equals("AssertConstraintUsage")) {
				results.add(constraint(member, new Instance(member, instance, instance.path), "assert"));
			} else if (isPart(member) && path.add(member)) {
				String step = instance.path.isEmpty() ? member.name : instance.path + "." + member.name;
				assertions(member, new Instance(member, instance, step), results, path, level + 1);
				path.remove(member);
			}
		}
	}

	private static boolean isPart(Element e) {
		return (e.metaclass.equals("PartUsage") || e.metaclass.equals("ItemUsage")) && !e.isReference
				&& e.direction == null && e.role == null && e.value == null;
	}
}
