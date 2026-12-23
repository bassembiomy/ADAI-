package com.adia.sysmlv2.eval;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.resolve.Resolver;
import com.adia.sysmlv2.resolve.Workspace;

/** Decides requirements, constraints, cases and asserted constraints of parts. */
public final class ModelEvaluator {
	/* Limits far beyond real models; reaching one makes the result undetermined, never shorter. */
	private static final int MAX_REQUIREMENT_DEPTH = 500;
	private static final int MAX_PART_DEPTH = 100;
	private static final int MAX_CONSTRAINTS = 50_000;

	public static final String MEASURED_UNUSED = "measured values are not used by the requirement";

	private final Resolver resolver;
	private final Evaluator evaluator;
	private final SubjectBinding subjects;
	private final Occurrences occurrences;
	private final Bindings bindings;
	/** An assertion's verdict, and whether deciding it read a design value. */
	private record Asserted(Verdict verdict, boolean design) {
	}

	private final Map<Bindings.Assertion, Asserted> assertedResults = new HashMap<>();
	private final DesignLinks links;
	/** What the last requirement was judged on, and why nothing claims it, or null. */
	private final Set<String> judgedElements = new LinkedHashSet<>();
	private boolean designJudged;
	private final Map<String, Object> overrides;
	private final Taint taint;
	/** A measured value that names nothing: the value meant to replace a nominal one was not used. */
	private final String stray;
	/** The elements the current evaluation rests on, besides the features it reads. */
	private final Set<Element> involved = new LinkedHashSet<>();

	/** The case and requirement content the current evaluation has to account for, and what it did. */
	private final Set<Element> contents = new LinkedHashSet<>();
	private final Set<Element> evaluated = new LinkedHashSet<>();
	/** Cases being evaluated as sub-cases, to stop cycles. */
	private final Set<Element> openCases = new LinkedHashSet<>();

	public ModelEvaluator(Workspace workspace, Map<String, Object> overrides) {
		this.resolver = workspace.resolver;
		this.overrides = overrides == null ? Map.of() : overrides;
		this.evaluator = new Evaluator(resolver, this.overrides);
		this.evaluator.writes(new Writes(resolver, workspace.elements));
		// Before anything reads a value: linked attributes get theirs from the design.
		this.links = DesignLinks.isUsed(workspace) ? DesignLinks.of(workspace) : null;
		this.evaluator.design(links);
		this.bindings = Bindings.of(workspace);
		this.evaluator.bindings(bindings);
		this.occurrences = new Occurrences(evaluator, workspace.elements);
		this.evaluator.occurrences(occurrences);
		this.subjects = new SubjectBinding(evaluator, occurrences, this::closure, workspace.elements);
		this.taint = new Taint(workspace);
		this.stray = stray(workspace, this.overrides.keySet());
	}

	/**
	 * The requirements a 'satisfy' claims: the one it references or specializes, and the one it
	 * declares itself.
	 */
	public static List<Element> satisfied(Element satisfy) {
		List<Element> result = new ArrayList<>();
		for (List<Ref> refs : List.of(satisfy.references, satisfy.specializes)) {
			refs.stream().filter(r -> r.target != null && !r.target.isLibrary).forEach(r -> result.add(r.target));
		}
		if (satisfy.declaredName != null || satisfy.declaredShortName != null || satisfy.references.isEmpty()) {
			result.add(satisfy);
		}
		return result;
	}

	/** A key that is no id, qualified name, feature name or path of feature names; null if all are. */
	private static String stray(Workspace workspace, Set<String> keys) {
		if (keys.isEmpty()) return null;
		Set<String> known = new HashSet<>();
		for (Element e : workspace.elements) {
			known.add(e.id);
			known.add(e.qualifiedName);
			known.add(e.name);
		}
		return keys.stream().filter(key -> !known.contains(key)
				&& !Arrays.stream(key.split("\\.")).allMatch(known::contains)).findFirst().orElse(null);
	}

	public Evaluation evaluate(Element target) {
		restart();
		involved.add(target);
		Evaluation evaluation = judge(target);
		boolean ofItself = !isRequirement(target) && !target.metaclass.contains("Case");
		return complete(ofItself ? evaluation : consistent(evaluation));
	}

	private Evaluation judge(Element target) {
		if (isRequirement(target)) return requirement(target, null, null);
		evaluator.scope(evaluator.instance(target));
		if (target.metaclass.contains("Constraint")) return constraintElement(target);
		if (target.metaclass.startsWith("AnalysisCase")) return analysis(target);
		if (target.metaclass.contains("Case")) return caseElement(target);
		return assertions(target);
	}

	private void restart() {
		evaluator.restart();
		evaluator.touched.clear();
		evaluator.read.clear();
		evaluator.designRead = false;
		judgedElements.clear();
		designJudged = false;
		involved.clear();
		contents.clear();
		evaluated.clear();
	}

	/**
	 * Every verdict leaves through here: errors in what it rests on, or content that was not
	 * evaluated, take a TRUE away.
	 */
	private Evaluation complete(Evaluation evaluation) {
		if (evaluation.verdict() != Verdict.TRUE) return evaluation;
		involved.addAll(evaluator.touched);
		String obstacle = stray != null ? "the value given for '" + stray + "' matches nothing in the model"
				: taint.obstacle(involved);
		if (obstacle == null) {
			Set<Element> done = new LinkedHashSet<>(evaluated);
			done.addAll(evaluator.touched);
			obstacle = Unevaluated.member(contents, done);
		}
		Verdict verdict = new Evidence(true, obstacle).verdict();
		return new Evaluation(verdict, evaluation.constraints(), obstacle != null ? obstacle : evaluation.message(),
				evaluation.result());
	}

	/** A requirement judged on the design: the verdict, and the elements it was judged on. */
	public record DesignJudgement(Evaluation evaluation, List<String> elementIds) {
	}

	/**
	 * The requirement judged on what claims to satisfy it, or what its subject is bound to, if that
	 * reads a value the design gives; else null.
	 */
	public DesignJudgement design(Element requirement) {
		if (links == null) return null;
		Evaluation evaluation = evaluate(requirement);
		if (!evaluator.designRead || !designJudged) return null;
		String message = evaluation.message();
		if (message == null && evaluation.verdict() == Verdict.UNDETERMINED) {
			message = evaluation.constraints().stream().filter(c -> c.result() == Verdict.UNDETERMINED)
					.map(Evaluation.Constraint::message).filter(m -> m != null).findFirst().orElse(null);
		}
		return new DesignJudgement(new Evaluation(evaluation.verdict(), evaluation.constraints(), message),
				List.copyOf(judgedElements));
	}

	/** One value of a design: where it stands, and for a value given to the design what the model states. */
	public record DesignValue(String featureId, String feature, String name, boolean toDesign, String unit,
			Object value) {
	}

	/** A part with a design, and the values linked to it. */
	public record Design(String elementId, String name, String toolName, String uri, String configuration,
			List<DesignValue> values) {
	}

	/** The designs the model links, in document order. */
	public List<Design> designs() {
		if (links == null) return List.of();
		Map<Element, List<DesignValue>> values = new IdentityHashMap<>();
		for (DesignLinks.Link link : links.links().values()) {
			DesignLinks.Source source = links.sourceOf(link);
			if (source == null || !source.isComplete() || link.name().isEmpty()) continue;
			restart();
			Element feature = link.feature();
			String unit = null;
			Object value = null;
			try {
				unit = evaluator.unitOf(feature, link);
				if (link.toDesign()) value = stated(source.part(), feature, unit);
			} catch (Undetermined e) {
				// What cannot be computed is not given to the design.
			}
			values.computeIfAbsent(source.part(), k -> new ArrayList<>())
					.add(new DesignValue(link.id(), feature.name, link.name(), link.toDesign(), unit, value));
		}
		List<Design> designs = new ArrayList<>();
		// A design whose file is named but from which nothing is chosen yet is listed too: its parameters can be offered.
		links.sources().forEach((part, source) -> {
			List<DesignValue> own = values.get(part);
			if (own != null || source.isComplete()) {
				designs.add(new Design(part.id, part.name, source.toolName(), source.uri(), source.configuration(),
						own == null ? List.of() : own));
			}
		});
		return designs;
	}

	private Object stated(Element part, Element feature, String unit) {
		Instance instance = evaluator.instance(part);
		evaluator.scope(instance);
		Object value = Evaluator.set(evaluator.feature(evaluator.effective(part, feature), instance));
		if (value instanceof Quantity q) {
			Double number = evaluator.inUnit(q, feature, unit);
			return number == null ? null : Values.json(Quantity.finite(number, Dimension.ONE));
		}
		return value instanceof Boolean || value instanceof String ? value : null;
	}

	/** Evaluates a linked free expression in the context of an element. */
	public Object expression(Element context, Expr expression) {
		Instance instance = evaluator.instance(context);
		evaluator.scope(instance);
		return evaluator.evaluate(expression, instance);
	}

	private static boolean isRequirement(Element e) {
		return e.metaclass.contains("Requirement") || e.metaclass.startsWith("Concern")
				|| e.metaclass.startsWith("Viewpoint");
	}

	private Evaluation constraintElement(Element target) {
		Evaluation.Constraint result = constraint(target, evaluator.instance(target), target.role);
		return new Evaluation(result.result(), List.of(result), result.message());
	}

	/**
	 * A case holds when all the requirements it verifies hold, together with what the case itself
	 * requires and the verdict it returns.
	 */
	private Evaluation caseElement(Element target) {
		List<Evaluation.Constraint> results = new ArrayList<>();
		List<Verdict> verdicts = new ArrayList<>();
		Set<Element> types = closure(target);
		involved.addAll(types);
		boolean tool = ToolBinding.isTool(types);
		String message = null;
		for (Element verify : verifications(target)) {
			evaluator.watch(ToolBinding.variables(types));
			Evaluation evaluation = verify(verify, target);
			Verdict verdict = evaluation.verdict();
			if (tool && !evaluator.watchedRead() && verdict != Verdict.FALSE) {
				verdict = Verdict.UNDETERMINED;
				message = MEASURED_UNUSED;
			}
			verdicts.add(verdict);
			results.addAll(evaluation.constraints());
		}
		evaluator.watch(List.of());
		if (verdicts.isEmpty()) {
			Evaluation own = ownContent(target);
			results.addAll(own.constraints());
			if (!own.constraints().isEmpty()) verdicts.add(own.verdict());
			message = own.message() != null ? own.message() : "the case verifies no requirement";
		}
		String problem = ToolBinding.problem(types, overrides);
		if (problem != null) return new Evaluation(Verdict.UNDETERMINED, results, problem);
		unresolved(types, target, results);
		if (results.stream().anyMatch(c -> UNRESOLVED.equals(c.role()))) {
			verdicts.add(Verdict.UNDETERMINED);
		}
		return new Evaluation(Verdict.all(verdicts), results, message);
	}

	/** What a case that verifies nothing states, about its subject or else every use of its type. */
	private Evaluation ownContent(Element target) {
		Element subject = subject(target);
		SubjectBinding.Candidates judgedOn = subjects.candidates(target, subject, null);
		Uses uses = new Uses(judgedOn.unclaimed());
		List<Evaluation.Constraint> results = new ArrayList<>();
		List<Verdict> verdicts = new ArrayList<>();
		Instance root = evaluator.instance(target);
		for (int i = 0; i < Math.max(1, judgedOn.values().size()); i++) {
			Object tested = judgedOn.values().isEmpty() ? null : judgedOn.values().get(i);
			if (tested != null) root.bound.put(subject, tested);
			evaluator.testing(tested instanceof Instance part ? part : null);
			List<Evaluation.Constraint> own = caseConstraints(target);
			if (tested != null) root.bound.remove(subject);
			results.addAll(own);
			Verdict verdict = combined(own).verdict();
			verdicts.add(verdict);
			uses.add(tested, verdict);
		}
		return uses.decide(new Evaluation(Verdict.all(verdicts), results, null));
	}

	/* ---- what the case itself states ---- */

	/** Constraints of the objective and of the case body, and a returned VerdictKind. */
	private List<Evaluation.Constraint> caseConstraints(Element caseElement) {
		List<Evaluation.Constraint> results = new ArrayList<>();
		Instance instance = evaluator.instance(caseElement);
		Set<Element> types = closure(caseElement);
		involved.addAll(types);
		contents.addAll(types);
		for (Element type : types) {
			for (Element child : type.children) {
				if (child.metaclass.equals("VerificationCaseUsage") && child.role == null) {
					evaluated.add(child);
					results.add(subCase(child));
				} else if ("objective".equals(child.role)) {
					Gathering gathering = new Gathering(null);
					gather(child, new Instance(child, instance, ""), gathering);
					results.addAll(gathering.results);
				} else if (child.role == null && (child.metaclass.equals("AssertConstraintUsage")
						|| child.metaclass.equals("ConstraintUsage"))) {
					results.add(constraint(child, new Instance(child, instance, ""), "require"));
				}
			}
		}
		Evaluation.Constraint returned = returnedVerdict(caseElement, types, instance);
		if (returned != null) results.add(returned);
		boundVerdicts(caseElement, types, instance, results);
		return results;
	}

	/** A sub-case counts like a requirement of the case that contains it. */
	private Evaluation.Constraint subCase(Element subCase) {
		if (!openCases.add(subCase)) return undecided(subCase, "case", "the case contains itself");
		Object watching = evaluator.watching();
		Evaluation evaluation = caseElement(subCase);
		evaluator.watching(watching);
		openCases.remove(subCase);
		String name = "sub-case " + (subCase.name == null ? "" : "'" + subCase.name + "'");
		return new Evaluation.Constraint(subCase.id, name, "case", evaluation.verdict(), List.of(),
				evaluation.verdict() == Verdict.TRUE ? null : name + " is " + evaluation.verdict().text());
	}

	/** 'bind verdict = x;' states the case's verdict; other bindings are not evaluated. */
	private void boundVerdicts(Element caseElement, Set<Element> types, Instance instance,
			List<Evaluation.Constraint> into) {
		Element kind = resolver.find("VerificationCases::VerdictKind");
		if (kind == null) return;
		for (Element type : types) {
			for (Element child : type.children) {
				if (!child.metaclass.equals("BindingConnectorAsUsage") || child.ends.size() != 2) continue;
				for (int i = 0; i < 2; i++) {
					Ref verdict = child.ends.get(i).ref;
					Ref value = child.ends.get(1 - i).ref;
					if (verdict == null || value == null || !isVerdict(verdict.target, kind)) continue;
					evaluated.add(child);
					Expr expression = new Expr(Expr.Kind.NAME, value.start());
					expression.ref = value;
					into.add(stated(caseElement, child, expression, instance, kind, true));
					break;
				}
			}
		}
	}

	private boolean isVerdict(Element feature, Element kind) {
		return feature != null && "verdict".equals(feature.name) && resolver.conforms(feature, kind);
	}

	/** The verdict the case states itself; null if it states none. A stated pass adds nothing. */
	private Evaluation.Constraint returnedVerdict(Element caseElement, Set<Element> types, Instance instance) {
		Element kind = resolver.find("VerificationCases::VerdictKind");
		if (kind == null) return null;
		List<Element> verdicts = new ArrayList<>();
		for (Element type : types) {
			if (type.expression != null) verdicts.add(type);
			type.children.stream().filter(c -> c.value != null && ("return".equals(c.role)
					|| c.redefines.stream().anyMatch(ref -> isVerdict(ref.target, kind)))).forEach(verdicts::add);
		}
		List<Element> applying = resolver.mostSpecific(verdicts);
		if (applying.size() > 1) return undecided(caseElement, "verdict", "the case states several verdicts");
		for (Element stated : applying) {
			Element type = stated.expression != null ? stated : null;
			evaluated.add(stated);
			boolean declared = stated != type && resolver.conforms(stated, kind);
			Expr expression = stated == type ? type.expression : stated.value.expr;
			return stated(caseElement, stated, expression, instance, kind, declared);
		}
		return null;
	}

	/** A stated verdict as a constraint of the case; null if the value is not meant as a verdict. */
	private Evaluation.Constraint stated(Element caseElement, Element at, Expr expression, Instance instance,
			Element kind, boolean declared) {
		try {
			Object value = evaluator.evaluate(expression, instance);
			if (!(value instanceof Element literal) || literal.owner != kind) {
				return declared ? undecided(caseElement, "verdict", "the returned verdict cannot be read") : null;
			}
			Boolean passes = "pass".equals(literal.name) ? Boolean.TRUE
					: "fail".equals(literal.name) ? Boolean.FALSE : null;
			return new Evaluation.Constraint(at.id, "verdict " + literal.name, "verdict",
					new Evidence(passes, null).verdict(), List.of(),
					passes == null ? "the case returns " + literal.name : null);
		} catch (Undetermined e) {
			return undecided(caseElement, "verdict", "the returned verdict is not known: " + e.getMessage());
		}
	}

	/** An analysis case also has a result value; its verdict comes from the requirements it verifies. */
	private Evaluation analysis(Element target) {
		Evaluation verified = caseElement(target);
		Evaluation.Result result;
		Verdict verdict = verified.verdict();
		String tool = ToolBinding.problem(closure(target), overrides);
		if (tool != null) {
			return new Evaluation(Verdict.UNDETERMINED, verified.constraints(), tool,
					new Evaluation.Result(null, null, tool));
		}
		try {
			Element study = resolver.find("TradeStudies::TradeStudy");
			Object value;
			if (study != null && resolver.conforms(target, study)) {
				value = tradeStudy(target);
				// The selected alternative meets the study's objective by the way it is selected.
				if (verifications(target).isEmpty() && verified.constraints().isEmpty()) {
					verdict = new Evidence(true, null).verdict();
				}
			} else {
				value = Evaluator.set(returned(target));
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
		List<Element> stating = resolver.mostSpecific(closure(target).stream().filter(
				type -> type.expression != null || type.children.stream().anyMatch(c -> "return".equals(c.role))).toList());
		if (stating.size() > 1) throw new Undetermined("the analysis case inherits several results");
		for (Element type : stating) {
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
		return applying(target, child -> name.equals(child.name));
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
		restart();
		involved.add(verify);
		involved.addAll(closure(caseElement));
		evaluator.scope(evaluator.instance(caseElement));
		String tool = ToolBinding.problem(closure(caseElement), overrides);
		Evaluation evaluation = verify(verify, caseElement);
		if (tool != null) return new Evaluation(Verdict.UNDETERMINED, evaluation.constraints(), tool);
		return complete(consistent(evaluation));
	}

	/**
	 * A model that asserts something untrue, or undecidable, about a value proves nothing with it.
	 * A violation stays one: the stated value itself breaks the requirement.
	 */
	private Evaluation consistent(Evaluation evaluation) {
		if (evaluation.verdict() != Verdict.TRUE || !bindings.hasAssertions()) return evaluation;
		Set<Bindings.Assertion> about = new LinkedHashSet<>();
		Set<Element> features = new LinkedHashSet<>();
		for (List<Element> path : evaluator.read) {
			about.addAll(bindings.assertionsAbout(path));
			features.add(path.get(path.size() - 1));
		}
		// What is computed from a structure reads its features, not the structure.
		features.removeIf(Occurrences::isOccurrence);
		about.addAll(bindings.assertionsReaching(features));
		for (Bindings.Assertion assertion : about) {
			evaluator.restart();
			Asserted known = assertedResults.get(assertion);
			if (known == null) {
				boolean read = evaluator.designRead;
				evaluator.designRead = false;
				known = new Asserted(holds(assertion), evaluator.designRead);
				evaluator.designRead = read;
				assertedResults.put(assertion, known);
			}
			evaluator.designRead |= known.design();
			Verdict result = known.verdict();
			if (result == Verdict.TRUE) continue;
			Element stated = stated(assertion.element());
			String text = stated == null ? String.valueOf(assertion.element().name)
					: stated.file.text.substring(stated.expression.start, stated.expression.end);
			return new Evaluation(Verdict.UNDETERMINED, evaluation.constraints(), "the model's assertion '" + text
					+ (result == Verdict.FALSE ? "' does not hold" : "' cannot be decided"), evaluation.result());
		}
		return evaluation;
	}

	private Verdict holds(Bindings.Assertion assertion) {
		try {
			Instance context = assertion.context().isEmpty() ? evaluator.instance(assertion.element().owner)
					: evaluator.occurrence(assertion.context());
			return constraint(assertion.element(), new Instance(assertion.element(), context, context.path), "assert")
					.result();
		} catch (Undetermined e) {
			return Verdict.UNDETERMINED;
		}
	}

	/**
	 * The 'verify' usages of a tool case with results that read at least one measured value, or null
	 * if the case has no results to use.
	 */
	public Set<Element> readingMeasuredValues(Element caseElement) {
		Set<Element> types = closure(caseElement);
		if (!ToolBinding.isTool(types) || ToolBinding.problem(types, overrides) != null) return null;
		Set<Element> reading = Collections.newSetFromMap(new IdentityHashMap<>());
		evaluator.scope(evaluator.instance(caseElement));
		for (Element verify : verifications(caseElement)) {
			restart();
			evaluator.watch(ToolBinding.variables(types));
			verify(verify, caseElement);
			if (evaluator.watchedRead()) reading.add(verify);
		}
		evaluator.watch(List.of());
		return reading;
	}

	/** The verify usage is read within this case, so that the case's redefinitions apply to it. */
	private Evaluation verify(Element verify, Element caseElement) {
		Instance context = evaluator.instance(caseElement);
		if (verify.owner != null && verify.owner != caseElement) context = new Instance(verify.owner, context, "");
		return requirement(verify, context, caseElement);
	}

	/* ---- requirements ---- */

	/** @param caseElement the case that verifies the requirement, or null. */
	private Evaluation requirement(Element requirement, Instance context, Element caseElement) {
		Element caseSubject = caseElement == null ? null : subject(caseElement);
		Element subject = subject(requirement);
		SubjectBinding.Candidates judgedOn = subjects.candidates(requirement, subject, caseSubject);
		List<Object> candidates = judgedOn.values();
		Uses uses = new Uses(judgedOn.unclaimed());
		List<Object> homes = homes(requirement);
		List<Evaluation.Constraint> results = new ArrayList<>();
		List<Verdict> verdicts = new ArrayList<>();
		String message = null;
		String ownFailure = null;
		int count = Math.max(1, candidates.size());
		for (int n = 0; n < count * Math.max(1, homes.size()); n++) {
			int i = n % count;
			Object home = homes.isEmpty() ? null : homes.get(n / count);
			if (home instanceof Undetermined unknown) {
				message = unknown.getMessage();
				verdicts.add(Verdict.UNDETERMINED);
				continue;
			}
			Instance instance = home instanceof Instance found ? new Instance(requirement, found, found.path)
					: context != null ? new Instance(requirement, context, "")
					: new Instance(requirement, requirement.owner == null ? null : evaluator.instance(requirement.owner), "");
			if (context == null) evaluator.scope(instance);
			Object tested = candidates.isEmpty() ? null : candidates.get(i);
			if (tested != null) instance.bound.put(subject, tested);
			if (tested instanceof Instance part && ownFailure == null) ownFailure = ownConstraint(part);
			evaluator.testing(tested instanceof Instance part ? part : null);
			if (tested == null) tested = statedSubject(requirement, instance);
			if (tested instanceof Instance part && part.identity.id != null) judgedElements.add(part.identity.id);
			designJudged |= judgedOn.unclaimed() == null && (tested != null || subject == null
					|| !subject.specializes.isEmpty() || !subject.references.isEmpty());
			int first = verdicts.size();
			Evaluation one = judged(requirement, instance, tested);
			results.addAll(one.constraints());
			verdicts.add(one.verdict());
			if (one.message() != null) message = one.message();
			if (caseElement != null) {
				// What the case itself states is about the same tested element.
				Instance root = evaluator.instance(caseElement);
				if (tested != null && caseSubject != null) root.bound.put(caseSubject, tested);
				List<Evaluation.Constraint> own = caseConstraints(caseElement);
				if (caseSubject != null) root.bound.remove(caseSubject);
				if (!own.isEmpty()) {
					Evaluation stated = combined(own);
					results.addAll(own);
					verdicts.add(stated.verdict());
					if (stated.verdict() != Verdict.TRUE && stated.message() != null) message = stated.message();
				}
			}
			uses.add(tested, Verdict.all(verdicts.subList(first, verdicts.size())));
		}
		if (ownFailure != null) message = message == null ? ownFailure : message + "; " + ownFailure;
		SubjectBinding.Conflict conflict = judgedOn.conflict();
		if (conflict != null && (!conflict.ofCase() || Verdict.all(verdicts) == Verdict.TRUE)) {
			return new Evaluation(Verdict.UNDETERMINED, results, conflict.message());
		}
		return uses.decide(new Evaluation(Verdict.all(verdicts), results, message));
	}

	/**
	 * Judging every use of a type, because none is claimed: they prove the requirement only together,
	 * and one that fails does not say that the design element meant to satisfy it does.
	 */
	private final class Uses {
		private final String unclaimed;
		private boolean read;
		private String failing;

		Uses(String unclaimed) {
			this.unclaimed = unclaimed;
		}

		/** Records the outcome of the use judged last. */
		void add(Object use, Verdict verdict) {
			read |= evaluator.testedRead();
			evaluator.testing(null);
			if (unclaimed == null || verdict == Verdict.TRUE || failing != null) return;
			String name = use instanceof Instance i ? "'" + i.path + "'" : "one use";
			failing = name + (verdict == Verdict.FALSE ? " does not meet it" : " cannot be decided");
		}

		Evaluation decide(Evaluation evaluation) {
			// Without reading the tested element, every use gives the same verdict.
			if (failing == null || !read) return evaluation;
			return new Evaluation(Verdict.UNDETERMINED, evaluation.constraints(), unclaimed + ", and " + failing,
					evaluation.result());
		}
	}

	/**
	 * What the tested part asserts about itself does not decide the requirement, but whoever reads
	 * the verdict should know if it does not hold.
	 */
	private String ownConstraint(Instance part) {
		List<Evaluation.Constraint> own = new ArrayList<>();
		// What is read only to report on the part is not what the verdict rests on.
		Set<List<Element>> read = new LinkedHashSet<>(evaluator.read);
		boolean design = evaluator.designRead;
		assertions(part.element, part, own, Collections.newSetFromMap(new IdentityHashMap<>()), 0);
		evaluator.read.retainAll(read);
		evaluator.designRead = design;
		return own.stream().filter(c -> c.result() != Verdict.TRUE).findFirst()
				.map(c -> "the tested part's own constraint "
						+ (c.result() == Verdict.FALSE ? "does not hold: " : "cannot be decided: ") + c.text())
				.orElse(null);
	}

	/**
	 * The occurrences whose requirement is meant, when the one referred to is declared within a part:
	 * the part named on the way, or else every occurrence of the part that declares it. Empty
	 * otherwise.
	 */
	private List<Object> homes(Element usage) {
		if (usage.references.isEmpty()) return List.of();
		Ref ref = usage.references.get(0);
		Element declaring = ref.target == null ? null : ref.target.owner;
		if (declaring == null || !Occurrences.isDesign(declaring)) return List.of();
		try {
			int steps = Occurrences.steps(ref);
			return steps > 1 ? occurrences.of(ref, usage.owner, steps - 1) : occurrences.of(declaring);
		} catch (Undetermined e) {
			return List.of(e);
		}
	}

	/** The requirement for one tested element. */
	private Evaluation judged(Element requirement, Instance instance, Object tested) {
		if (tested == null) tested = statedSubject(requirement, instance);
		Gathering gathering = new Gathering(tested);
		gather(requirement, instance, gathering);
		return combined(gathering.results);
	}

	/** If all assumptions hold, all required constraints must. */
	private static Evaluation combined(List<Evaluation.Constraint> results) {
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
				if (c.text().isEmpty() && c.message() != null) message = c.message();
			}
		}
		if (required.isEmpty()) message = "the requirement has no constraint";
		Verdict verdict = assumed ? Verdict.all(required) : Verdict.UNDETERMINED;
		return new Evaluation(verdict, results, message);
	}

	/** The subject value the requirement states itself, handed on to the requirements within it. */
	private Object statedSubject(Element requirement, Instance instance) {
		Element subject = subject(requirement);
		if (subject == null || evaluator.valued(subject) == null) return null;
		try {
			return evaluator.feature(subject, instance);
		} catch (Undetermined e) {
			return e;
		}
	}

	private Element subject(Element element) {
		return applying(element, child -> "subject".equals(child.role));
	}

	/** The member that applies among all that the element and its generals declare, or null. */
	private Element applying(Element element, Predicate<Element> wanted) {
		List<Element> found = resolver.mostSpecific(closure(element).stream()
				.flatMap(type -> type.children.stream()).filter(wanted).toList());
		return found.size() < 2 ? found.isEmpty() ? null : found.get(0) : resolver.compose(element, found);
	}

	/** The state of collecting the constraints of one requirement. */
	private static final class Gathering {
		final Object subject;
		final List<Evaluation.Constraint> results = new ArrayList<>();
		/** The requirements being expanded, to stop cycles. */
		final Set<Element> open = Collections.newSetFromMap(new IdentityHashMap<>());

		Gathering(Object subject) {
			this.subject = subject;
		}
	}

	/** Collects assumed and required constraints, nested and referenced requirements included. */
	private void gather(Element requirement, Instance instance, Gathering into) {
		if (!into.open.add(requirement)) return;
		if (into.open.size() > MAX_REQUIREMENT_DEPTH || into.results.size() > MAX_CONSTRAINTS) {
			into.results.add(undecided(requirement, "require", "the requirement is too large to evaluate completely"));
		} else {
			Set<Element> types = closure(requirement);
			involved.addAll(types);
			contents.addAll(types);
			// Nested requirements are evaluated here, whether or not they end up among the results.
			types.forEach(type -> type.children.stream()
					.filter(c -> c.metaclass.equals("RequirementUsage") && c.role == null).forEach(evaluated::add));
			unresolved(types, requirement, into.results);
			for (Element member : members(types)) {
				boolean nested = member.metaclass.equals("RequirementUsage") && member.role == null;
				// A framed concern is a requirement this one must satisfy.
				nested |= "frame".equals(member.role);
				boolean stated = "assume".equals(member.role) || "require".equals(member.role)
						|| member.metaclass.equals("AssertConstraintUsage");
				if (!nested && !stated) continue;
				Element referenced = member.references.isEmpty() ? null : member.references.get(0).target;
				Instance own = new Instance(member, instance, instance.path);
				if (nested || isRequirement(member) || referenced != null && isRequirement(referenced)) {
					List<Object> homes = homes(member);
					if (homes.isEmpty()) inner(member, own, into);
					for (Object home : homes) {
						if (home instanceof Instance found) {
							inner(member, new Instance(member, found, found.path), into);
						} else {
							into.results.add(undecided(member, "require",
									"the part that declares the requirement cannot be determined"));
						}
					}
				} else {
					unresolved(Set.of(member), member, into.results);
					into.results.add(constraint(member, own, "assume".equals(member.role) ? "assume" : "require"));
				}
			}
		}
		into.open.remove(requirement);
	}

	/** A requirement within another is about the same tested element and must itself state something. */
	private void inner(Element member, Instance own, Gathering into) {
		Element subject = subject(member);
		if (into.subject != null && subject != null && evaluator.valued(subject) == null) {
			own.bound.put(subject, into.subject);
		}
		int before = into.results.size();
		boolean cycle = into.open.contains(member);
		gather(member, own, into);
		boolean states = into.results.subList(before, into.results.size()).stream()
				.anyMatch(c -> !"assume".equals(c.role()));
		if (!states && !cycle) {
			into.results.add(undecided(member, "require",
					"the requirement " + (member.name == null ? "" : "'" + member.name + "' ") + "has no constraint"));
		}
	}

	private List<Element> members(Set<Element> types) {
		return resolver.unredefined(types.stream().flatMap(type -> type.children.stream()).toList());
	}

	private static final String UNRESOLVED = "unresolved";

	/** A name that cannot be found may have stood for constraints or values. */
	private void unresolved(Set<Element> types, Element reportedOn, List<Evaluation.Constraint> into) {
		for (Element type : types) {
			for (List<Ref> refs : List.of(type.types, type.specializes, type.references, type.redefines)) {
				for (Ref ref : refs) {
					if (ref.target == null) {
						into.add(undecided(reportedOn, UNRESOLVED, "'" + ref.text + "' is not resolved"));
						return;
					}
				}
			}
		}
	}

	private static Evaluation.Constraint undecided(Element element, String role, String message) {
		return new Evaluation.Constraint(element.id, "", role, Verdict.UNDETERMINED, List.of(), message);
	}

	/* ---- constraints ---- */

	private Evaluation.Constraint constraint(Element element, Instance instance, String role) {
		involved.add(element);
		Element stated = stated(element);
		if (stated != null) involved.add(stated);
		if (stated == null) {
			return new Evaluation.Constraint(element.id, "", role, Verdict.UNDETERMINED, List.of(),
					"the constraint has no expression");
		}
		Expr x = stated.expression;
		String text = stated.file.text.substring(x.start, x.end);
		List<Evaluation.Operand> operands = new ArrayList<>();
		listed(x, instance, operands);
		Boolean holds = null;
		String message = null;
		try {
			holds = Evaluator.truth(evaluator.evaluate(x, instance)) != element.isNegated;
		} catch (Undetermined e) {
			message = e.getMessage();
		}
		Verdict verdict = new Evidence(holds, null).verdict();
		return new Evaluation.Constraint(element.id, text, role, verdict, operands, message);
	}

	/**
	 * The element, or the constraint it specializes or references, that states an expression. Null if
	 * none does, or if unrelated ones state different ones.
	 */
	private Element stated(Element element) {
		if (element.expression != null) return element;
		List<Element> found = resolver.mostSpecific(
				resolver.closure(element).stream().filter(e -> e.expression != null).toList());
		return found.size() == 1 ? found.get(0) : null;
	}

	/** The values of the names in a constraint, for the reader: looking them up judges nothing. */
	private void listed(Expr x, Instance instance, List<Evaluation.Operand> into) {
		boolean read = evaluator.designRead;
		operands(x, instance, into);
		evaluator.designRead = read;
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
		assertions(target, evaluator.instance(target), results, Collections.newSetFromMap(new IdentityHashMap<>()), 0);
		String message = results.isEmpty() ? "no constraint is asserted" : null;
		return new Evaluation(Verdict.all(results.stream().map(Evaluation.Constraint::result).toList()), results,
				message);
	}

	private void assertions(Element element, Instance instance, List<Evaluation.Constraint> results,
			Set<Element> path, int level) {
		if (level > MAX_PART_DEPTH || results.size() > MAX_CONSTRAINTS) {
			results.add(undecided(element, "assert", "the structure is too large to evaluate completely"));
			return;
		}
		Set<Element> types = closure(element);
		involved.addAll(types);
		unresolved(types, element, results);
		for (Element member : members(types)) {
			if (member.metaclass.equals("AssertConstraintUsage")) {
				results.add(constraint(member, new Instance(member, instance, instance.path), "assert"));
			} else if (isPart(member)) {
				Element part;
				try {
					part = evaluator.effective(element, member);
				} catch (Undetermined e) {
					results.add(undecided(member, "assert", e.getMessage()));
					continue;
				}
				// Several declarations of one part are judged once, as the member they amount to.
				if (!path.add(part)) continue;
				String step = instance.path.isEmpty() ? part.name : instance.path + "." + part.name;
				assertions(part, new Instance(part, instance, step), results, path, level + 1);
				path.remove(part);
			}
		}
	}

	private static boolean isPart(Element e) {
		return (e.metaclass.equals("PartUsage") || e.metaclass.equals("ItemUsage")) && !e.isReference
				&& e.direction == null && e.role == null && e.value == null;
	}
}
