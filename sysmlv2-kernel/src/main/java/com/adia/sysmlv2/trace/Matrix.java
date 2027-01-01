package com.adia.sysmlv2.trace;

import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.Deadline;
import com.adia.sysmlv2.eval.Evaluation;
import com.adia.sysmlv2.eval.ModelEvaluator;
import com.adia.sysmlv2.eval.Verdict;
import com.adia.sysmlv2.model.Docs;
import com.adia.sysmlv2.model.Annotations;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.resolve.Workspace;

/** The requirement verification matrix: cases as columns, requirements as rows. */
public final class Matrix {
	/** Values measured outside the model for one case; a non-null error means the run failed. */
	public record CaseResult(Map<String, Object> overrides, String error) {
	}

	public record Variable(String feature, String name, String measure, Number startTime, Number stopTime) {
	}

	public record Tool(String toolName, String uri) {
	}

	public record Case(String id, String name, String qualifiedName, Tool tool, List<Variable> variables) {
	}

	public record Cell(String caseId, Verdict verdict, List<Evaluation.Constraint> constraints, String message) {
	}

	public record Row(String requirementId, String reqId, String name, String statement, List<String> satisfiedBy,
			List<String> verifiedBy, List<String> derivedFrom, List<String> refinedBy, List<String> allocatedTo,
			Verdict verdict, List<Cell> cells, ModelEvaluator.DesignJudgement design) {
	}

	public record Result(List<Case> cases, List<Row> rows, List<ModelEvaluator.Design> designs) {
	}

	private static final Set<String> CONCERNS = Set.of("ConcernDefinition", "ConcernUsage", "ViewpointDefinition",
			"ViewpointUsage");

	private final Workspace workspace;
	private final Model model;
	private final Map<String, CaseResult> results;
	private final List<Element> cases = new ArrayList<>();
	private final ModelEvaluator plain;
	/** For each tool case with results: its 'verify' usages that read a measured value. */
	private final Map<Element, Set<Element>> reading = new IdentityHashMap<>();

	private Matrix(Workspace workspace, Map<String, CaseResult> results) {
		this.workspace = workspace;
		this.model = new Model(workspace);
		this.results = results;
		this.plain = new ModelEvaluator(workspace, Map.of());
	}

	public static Result build(Workspace workspace, Map<String, CaseResult> results) {
		return new Matrix(workspace, results).build();
	}

	private Result build() {
		Set<Element> used = usedDefinitions();
		for (Element e : workspace.elements) {
			if (!e.metaclass.startsWith("VerificationCase") && !e.metaclass.startsWith("AnalysisCase")) continue;
			if (e.metaclass.endsWith("Usage") || !used.contains(e)) cases.add(e);
		}
		Set<Element> claimed = claimedByModel();
		List<Element> requirements = requirements(used).stream()
				.filter(r -> !r.inUsedLibrary() || claimed.contains(r)).toList();
		// A case of a used library is a column only if it checks a requirement that has a row.
		Set<Element> listed = java.util.Collections.newSetFromMap(new IdentityHashMap<>());
		listed.addAll(requirements);
		cases.removeIf(c -> c.inUsedLibrary() && plain.verifications(c).stream()
				.noneMatch(v -> listed.contains(Model.subjectRequirement(v))));
		List<ModelEvaluator> evaluators = new ArrayList<>();
		List<Map<Element, List<Element>>> byCase = new ArrayList<>();
		for (Element caseElement : cases) {
			CaseResult result = results.get(caseElement.id);
			evaluators.add(result == null ? plain
					: new ModelEvaluator(workspace, result.overrides()));
			Map<Element, List<Element>> verifies = new IdentityHashMap<>();
			for (Element verify : plain.verifications(caseElement)) {
				verifies.computeIfAbsent(Model.subjectRequirement(verify), k -> new ArrayList<>(1)).add(verify);
			}
			byCase.add(verifies);
			Set<Element> read = evaluators.get(evaluators.size() - 1).readingMeasuredValues(caseElement);
			if (read != null) reading.put(caseElement, read);
		}
		// Concerns and viewpoints are answered by views; only a verified one is a row.
		requirements = requirements.stream()
				.filter(r -> !isConcern(r) || byCase.stream().anyMatch(verifies -> verifies.containsKey(r))).toList();
		List<Row> rows = new ArrayList<>();
		Links links = new Links(sources(model.satisfactions()), targets(model.derivations()),
				sources(model.refinements()), targets(model.allocations()));
		for (Element requirement : requirements) rows.add(row(requirement, byCase, evaluators, links));
		return new Result(cases.stream().map(this::describe).toList(), rows, plain.designs());
	}

	/** The requirements that the model itself, not a used library, satisfies or verifies. */
	private Set<Element> claimedByModel() {
		Set<Element> claimed = java.util.Collections.newSetFromMap(new IdentityHashMap<>());
		for (Element e : workspace.elements) {
			if (e.inUsedLibrary()) continue;
			if (e.metaclass.equals("SatisfyRequirementUsage")) claimed.addAll(ModelEvaluator.satisfied(e));
		}
		for (Element c : cases) {
			if (c.inUsedLibrary()) continue;
			for (Element verify : plain.verifications(c)) claimed.add(Model.subjectRequirement(verify));
		}
		return claimed;
	}

	private Set<Element> usedDefinitions() {
		Set<Element> used = java.util.Collections.newSetFromMap(new IdentityHashMap<>());
		for (Element e : workspace.elements) {
			if (e.isFeature()) {
				for (Element general : model.closure(e)) {
					if (general != e && general.isDefinition()) used.add(general);
				}
			}
		}
		return used;
	}

	/** The traceability relationships by requirement, computed once for all rows. */
	private record Links(Map<Element, Set<String>> satisfiedBy, Map<Element, Set<String>> derivedFrom,
			Map<Element, Set<String>> refinedBy, Map<Element, Set<String>> allocatedTo) {
	}

	/**
	 * Every requirement usage the model declares, wherever it declares it, and identified definitions
	 * that nothing uses yet. A usage that only refers to another is not one of its own.
	 */
	private List<Element> requirements(Set<Element> used) {
		return workspace.elements.stream().filter(e -> {
			if (e.metaclass.equals("SatisfyRequirementUsage")) {
				return e.references.isEmpty() || e.declaredName != null || e.declaredShortName != null;
			}
			if (e.metaclass.equals("RequirementUsage") || e.metaclass.equals("ConcernUsage")
					|| e.metaclass.equals("ViewpointUsage")) {
				if ("objective".equals(e.role) || "subject".equals(e.role)) return false;
				return e.references.isEmpty() || e.declaredName != null || e.declaredShortName != null;
			}
			return e.metaclass.equals("RequirementDefinition") && e.declaredShortName != null && !used.contains(e);
		}).toList();
	}

	/** A concern or viewpoint, or a requirement usage that is one by its type or reference. */
	private boolean isConcern(Element requirement) {
		return model.closure(requirement).stream().anyMatch(e -> CONCERNS.contains(e.metaclass));
	}

	private Row row(Element requirement, List<Map<Element, List<Element>>> byCase, List<ModelEvaluator> evaluators,
			Links links) {
		List<Cell> cells = new ArrayList<>();
		for (int i = 0; i < cases.size(); i++) {
			Deadline.check();
			List<Element> verifies = byCase.get(i).get(requirement);
			if (verifies != null) cells.add(cell(cases.get(i), verifies, evaluators.get(i)));
		}
		ModelEvaluator.DesignJudgement design = plain.design(requirement);
		List<Verdict> verdicts = new ArrayList<>(cells.stream().map(Cell::verdict).toList());
		if (design != null) verdicts.add(design.evaluation().verdict());
		Verdict verdict = Verdict.all(verdicts);
		return new Row(requirement.id, requirement.declaredShortName, requirement.name, statement(requirement),
				ids(links.satisfiedBy(), requirement), cells.stream().map(Cell::caseId).toList(),
				ids(links.derivedFrom(), requirement), ids(links.refinedBy(), requirement),
				ids(links.allocatedTo(), requirement), verdict, cells, design);
	}

	private Cell cell(Element caseElement, List<Element> verifies, ModelEvaluator evaluator) {
		CaseResult result = results.get(caseElement.id);
		if (result != null && result.error() != null) {
			return new Cell(caseElement.id, Verdict.UNDETERMINED, List.of(), result.error());
		}
		String stray = result == null ? null : unknownKey(caseElement, result.overrides());
		if (stray != null) {
			return new Cell(caseElement.id, Verdict.UNDETERMINED, List.of(),
					"the result '" + stray + "' matches no attribute of the case");
		}
		List<Verdict> verdicts = new ArrayList<>();
		List<Evaluation.Constraint> constraints = new ArrayList<>();
		String message = null;
		for (Element verify : verifies) {
			Evaluation evaluation = evaluator.verification(verify, caseElement);
			verdicts.add(evaluation.verdict());
			constraints.addAll(evaluation.constraints());
			if (evaluation.message() != null) message = evaluation.message();
		}
		Verdict verdict = Verdict.all(verdicts);
		Set<Element> read = reading.get(caseElement);
		if (read != null && !read.containsAll(verifies)) {
			// In a case that measures, a requirement no measurement enters must not read as a pass.
			if (verdict != Verdict.FALSE) verdict = Verdict.UNDETERMINED;
			message = ModelEvaluator.MEASURED_UNUSED;
		}
		return new Cell(caseElement.id, verdict, constraints, message);
	}

	private String statement(Element requirement) {
		for (Element e : model.closure(requirement)) {
			String doc = Docs.of(e);
			if (doc != null) return doc;
		}
		return null;
	}

	/** A plain name among the results that the case has no feature for, or null. */
	private String unknownKey(Element caseElement, Map<String, Object> overrides) {
		for (String key : overrides.keySet()) {
			if (key.contains("::") || key.contains(".") || workspace.elements.stream().anyMatch(e -> e.id.equals(key))) {
				continue;
			}
			boolean owned = model.closure(caseElement).stream()
					.anyMatch(type -> type.children.stream().anyMatch(c -> key.equals(c.name)));
			if (!owned) return key;
		}
		return null;
	}

	private static Map<Element, Set<String>> sources(List<Model.Link> links) {
		Map<Element, Set<String>> result = new IdentityHashMap<>();
		for (Model.Link link : links) add(result, link.target(), link.source());
		return result;
	}

	private static Map<Element, Set<String>> targets(List<Model.Link> links) {
		Map<Element, Set<String>> result = new IdentityHashMap<>();
		for (Model.Link link : links) add(result, link.source(), link.target());
		return result;
	}

	private static void add(Map<Element, Set<String>> into, Element key, Element value) {
		if (value.id != null) into.computeIfAbsent(key, k -> new LinkedHashSet<>()).add(value.id);
	}

	private static List<String> ids(Map<Element, Set<String>> links, Element requirement) {
		return List.copyOf(links.getOrDefault(requirement, Set.of()));
	}

	/* ---- columns ---- */

	private Case describe(Element caseElement) {
		Tool tool = null;
		Map<String, Variable> variables = new LinkedHashMap<>();
		for (Element type : model.closure(caseElement)) {
			Map<String, Object> execution = Annotations.values(type, "ToolExecution");
			if (tool == null && execution != null) {
				tool = new Tool(text(execution.get("toolName")), text(execution.get("uri")));
			}
			for (Element feature : type.children) {
				Map<String, Object> variable = Annotations.values(feature, "ToolVariable");
				if (variable == null || feature.name == null) continue;
				Map<String, Object> measure = Annotations.values(feature, "Measure");
				Map<String, Object> window = measure == null ? Map.of() : measure;
				variables.putIfAbsent(feature.name, new Variable(feature.name, text(variable.get("name")),
						text(window.get("kind")), number(window.get("startTime")), number(window.get("stopTime"))));
			}
		}
		return new Case(caseElement.id, caseElement.name, caseElement.qualifiedName, tool,
				List.copyOf(variables.values()));
	}

	private static String text(Object value) {
		return value == null ? null : value.toString();
	}

	private static Number number(Object value) {
		return value instanceof Number n ? n : null;
	}
}
