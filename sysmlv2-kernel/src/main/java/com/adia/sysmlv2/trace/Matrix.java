package com.adia.sysmlv2.trace;

import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.eval.Evaluation;
import com.adia.sysmlv2.eval.ModelEvaluator;
import com.adia.sysmlv2.eval.Verdict;
import com.adia.sysmlv2.model.Docs;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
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
			Verdict verdict, List<Cell> cells) {
	}

	public record Result(List<Case> cases, List<Row> rows) {
	}

	private final Workspace workspace;
	private final Model model;
	private final Map<String, CaseResult> results;
	private final List<Element> cases = new ArrayList<>();
	private final ModelEvaluator plain;

	private Matrix(Workspace workspace, Map<String, CaseResult> results) {
		this.workspace = workspace;
		this.model = new Model(workspace);
		this.results = results;
		this.plain = new ModelEvaluator(workspace.resolver, workspace.elements, Map.of());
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
		Map<Element, List<Element>[]> verified = new IdentityHashMap<>();
		List<ModelEvaluator> evaluators = new ArrayList<>();
		List<Map<Element, List<Element>>> byCase = new ArrayList<>();
		for (Element caseElement : cases) {
			CaseResult result = results.get(caseElement.id);
			evaluators.add(result == null ? plain
					: new ModelEvaluator(workspace.resolver, workspace.elements, result.overrides()));
			Map<Element, List<Element>> verifies = new IdentityHashMap<>();
			for (Element verify : plain.verifications(caseElement)) {
				verifies.computeIfAbsent(Model.subjectRequirement(verify), k -> new ArrayList<>(1)).add(verify);
			}
			byCase.add(verifies);
		}
		List<Row> rows = new ArrayList<>();
		for (Element requirement : requirements(used)) rows.add(row(requirement, byCase, evaluators));
		return new Result(cases.stream().map(this::describe).toList(), rows);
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

	/** Declared requirement usages, and identified definitions that nothing uses yet. */
	private List<Element> requirements(Set<Element> used) {
		return workspace.elements.stream().filter(e -> {
			if (e.metaclass.equals("RequirementUsage")) return e.role == null && e.references.isEmpty();
			return e.metaclass.equals("RequirementDefinition") && e.declaredShortName != null && !used.contains(e);
		}).toList();
	}

	private Row row(Element requirement, List<Map<Element, List<Element>>> byCase, List<ModelEvaluator> evaluators) {
		List<Cell> cells = new ArrayList<>();
		for (int i = 0; i < cases.size(); i++) {
			List<Element> verifies = byCase.get(i).get(requirement);
			if (verifies != null) cells.add(cell(cases.get(i), verifies, evaluators.get(i)));
		}
		Verdict verdict = Verdict.all(cells.stream().map(Cell::verdict).toList());
		return new Row(requirement.id, requirement.declaredShortName, requirement.name, statement(requirement),
				sources(model.satisfactions(), requirement), cells.stream().map(Cell::caseId).toList(),
				targets(model.derivations(), requirement), sources(model.refinements(), requirement),
				targets(model.allocations(), requirement), verdict, cells);
	}

	private Cell cell(Element caseElement, List<Element> verifies, ModelEvaluator evaluator) {
		CaseResult result = results.get(caseElement.id);
		if (result != null && result.error() != null) {
			return new Cell(caseElement.id, Verdict.UNDETERMINED, List.of(), result.error());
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
		return new Cell(caseElement.id, Verdict.all(verdicts), constraints, message);
	}

	private String statement(Element requirement) {
		for (Element e : model.closure(requirement)) {
			String doc = Docs.of(e);
			if (doc != null) return doc;
		}
		return null;
	}

	private static List<String> sources(List<Model.Link> links, Element target) {
		Set<String> ids = new LinkedHashSet<>();
		links.stream().filter(l -> l.target() == target && l.source().id != null).forEach(l -> ids.add(l.source().id));
		return List.copyOf(ids);
	}

	private static List<String> targets(List<Model.Link> links, Element source) {
		Set<String> ids = new LinkedHashSet<>();
		links.stream().filter(l -> l.source() == source && l.target().id != null).forEach(l -> ids.add(l.target().id));
		return List.copyOf(ids);
	}

	/* ---- columns ---- */

	private Case describe(Element caseElement) {
		Tool tool = null;
		Map<String, Variable> variables = new LinkedHashMap<>();
		for (Element type : model.closure(caseElement)) {
			Map<String, Object> execution = metadata(type, "ToolExecution");
			if (tool == null && execution != null) {
				tool = new Tool(text(execution.get("toolName")), text(execution.get("uri")));
			}
			for (Element feature : type.children) {
				Map<String, Object> variable = metadata(feature, "ToolVariable");
				if (variable == null || feature.name == null) continue;
				Map<String, Object> measure = metadata(feature, "Measure");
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

	/** The values of an element's metadata of a library type, or null if it has none. */
	private static Map<String, Object> metadata(Element owner, String type) {
		for (Element child : owner.children) {
			if (!child.metaclass.startsWith("Metadata") || child.types.isEmpty()
					|| !child.types.get(0).simpleName().equals(type)) continue;
			Map<String, Object> values = new LinkedHashMap<>();
			for (Element feature : child.children) {
				if (feature.value == null) continue;
				Expr x = feature.value.expr;
				if (x.kind == Expr.Kind.LITERAL) values.put(feature.name, x.value);
				else if (x.kind == Expr.Kind.NAME) values.put(feature.name, x.ref.simpleName());
				else if (x.kind == Expr.Kind.UNARY && "-".equals(x.op) && x.args.get(0).value instanceof Number n) {
					values.put(feature.name, -n.doubleValue());
				}
			}
			return values;
		}
		return null;
	}
}
