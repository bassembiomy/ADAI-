package com.adia.sysmlv2.api;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.edit.Formatter;
import com.adia.sysmlv2.eval.DesignLinks;
import com.adia.sysmlv2.eval.Evaluation;
import com.adia.sysmlv2.eval.ModelEvaluator;
import com.adia.sysmlv2.eval.Undetermined;
import com.adia.sysmlv2.eval.Values;
import com.adia.sysmlv2.eval.Verdict;
import com.adia.sysmlv2.library.Library;
import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Linker;
import com.adia.sysmlv2.resolve.Workspace;
import com.adia.sysmlv2.syntax.Parsers;
import com.adia.sysmlv2.trace.Matrix;
import com.adia.sysmlv2.trace.TraceGraph;
import com.adia.sysmlv2.validate.Validator;

/** The /adia/v1 routes that compute over a model: evaluation, matrix, thread, impact, format. */
final class TraceRoutes {
	private final Library library;

	TraceRoutes(Library library) {
		this.library = library;
	}

	void register(Router router) {
		router.add("POST", "/adia/v1/evaluate", this::evaluate);
		router.add("POST", "/adia/v1/expression", this::expression);
		router.add("POST", "/adia/v1/matrix", this::matrix);
		router.add("POST", "/adia/v1/thread", this::thread);
		router.add("POST", "/adia/v1/impact", this::impact);
		router.add("POST", "/adia/v1/format", this::format);
	}

	private Workspace workspace(Map<?, ?> body) {
		return new Workspace(library, Request.files(body));
	}

	private static Element element(Workspace workspace, Map<?, ?> body, String key) {
		Object id = body.get(key);
		return workspace.elements.stream().filter(e -> e.id.equals(id)).findFirst()
				.orElseThrow(() -> new ApiException(404, "NOT_FOUND", "No element with the id given by '" + key + "'"));
	}

	private static Map<String, Object> overrides(Object value) {
		if (value == null) return Map.of();
		if (!(value instanceof Map<?, ?> map)) throw ApiException.badRequest("'overrides' must be an object");
		Map<String, Object> out = new HashMap<>();
		map.forEach((k, v) -> out.put(String.valueOf(k), v));
		return out;
	}

	private Object evaluate(Request request) {
		Map<?, ?> body = request.object();
		Workspace workspace = workspace(body);
		Validator.validate(workspace);
		design(workspace, body.get("design"));
		ModelEvaluator evaluator = new ModelEvaluator(workspace, overrides(body.get("overrides")));
		Evaluation evaluation = evaluator.evaluate(element(workspace, body, "targetId"));
		Map<String, Object> out = ElementView.object("verdict", evaluation.verdict().text(), "constraints",
				constraints(evaluation.constraints()));
		if (evaluation.message() != null) out.put("message", evaluation.message());
		Evaluation.Result result = evaluation.result();
		if (result != null) {
			out.put("value", result.value());
			out.put("unit", result.unit());
			out.put("undetermined", result.message() != null);
			if (result.message() != null) out.put("resultMessage", result.message());
		}
		return out;
	}

	private static List<Object> constraints(List<Evaluation.Constraint> constraints) {
		return constraints.stream().map(c -> {
			Map<String, Object> out = ElementView.object("id", c.id(), "text", c.text(), "role", c.role(), "result",
					c.result().text(), "operands", c.operands().stream()
							.map(o -> ElementView.object("name", o.name(), "value", o.value(), "unit", o.unit())).toList());
			if (c.message() != null) out.put("message", c.message());
			return (Object) out;
		}).toList();
	}

	private Object expression(Request request) {
		Map<?, ?> body = request.object();
		if (!(body.get("expression") instanceof String text)) {
			throw ApiException.badRequest("'expression' must be a string");
		}
		Workspace workspace = workspace(body);
		Element context = element(workspace, body, "contextId");
		Map<String, Object> overrides = overrides(body.get("overrides"));
		design(workspace, body.get("design"));
		Expr expression = Parsers.expression(new SourceFile(context.file.isKerml() ? "e.kerml" : "e.sysml", text));
		if (expression == null) return undetermined("the text is not an expression");
		List<Diagnostic> problems = new ArrayList<>();
		new Linker(workspace.resolver, problems).expression(expression, context);
		if (!problems.isEmpty()) return undetermined(problems.get(0).message());
		try {
			Object value = new ModelEvaluator(workspace, overrides).expression(context, expression);
			return ElementView.object("value", Values.json(value), "unit", Values.unit(value), "undetermined", false);
		} catch (Undetermined e) {
			return undetermined(e.getMessage());
		}
	}

	private static Object undetermined(String message) {
		return ElementView.object("value", null, "unit", null, "undetermined", true, "message", message);
	}

	private Object matrix(Request request) {
		Map<?, ?> body = request.object();
		Map<String, Matrix.CaseResult> results = new HashMap<>();
		if (body.get("results") instanceof Map<?, ?> given) {
			given.forEach((id, value) -> {
				if (!(value instanceof Map<?, ?> result)) throw ApiException.badRequest("each result must be an object");
				Object error = result.get("error");
				results.put(String.valueOf(id), new Matrix.CaseResult(overrides(result.get("overrides")),
						error == null ? null : error.toString()));
			});
		} else if (body.get("results") != null) {
			throw ApiException.badRequest("'results' must be an object");
		}
		Workspace workspace = workspace(body);
		Validator.validate(workspace);
		design(workspace, body.get("design"));
		Matrix.Result matrix = Matrix.build(workspace, results);
		return ElementView.object("cases", matrix.cases().stream().map(TraceRoutes::column).toList(), "rows",
				matrix.rows().stream().map(TraceRoutes::row).toList(), "designs",
				matrix.designs().stream().map(TraceRoutes::design).toList());
	}

	/** Hands the values the design tools reported, by feature id, to the workspace. */
	private static void design(Workspace workspace, Object value) {
		if (value == null) return;
		if (!(value instanceof Map<?, ?> map)) throw ApiException.badRequest("'design' must be an object");
		if (map.isEmpty()) return;
		DesignLinks links = DesignLinks.of(workspace);
		Map<String, DesignLinks.Input> inputs = new HashMap<>();
		map.forEach((id, given) -> {
			if (!links.has(String.valueOf(id))) throw ApiException.badRequest("'design' names no linked attribute: " + id);
			if (!(given instanceof Map<?, ?> entry)) throw ApiException.badRequest("each design value must be an object");
			Object unit = entry.get("unit");
			Object error = entry.get("error");
			if (error != null) {
				inputs.put(String.valueOf(id), new DesignLinks.Input(null, null, error.toString()));
			} else if (entry.get("value") instanceof Number number && (unit == null || unit instanceof String)) {
				inputs.put(String.valueOf(id), new DesignLinks.Input(number, (String) unit, null));
			} else {
				throw ApiException.badRequest("each design value needs a number 'value', with an optional 'unit', or an 'error'");
			}
		});
		links.give(inputs);
	}

	private static Object design(ModelEvaluator.Design d) {
		return ElementView.object("elementId", d.elementId(), "name", d.name(), "toolName", d.toolName(), "uri", d.uri(),
				"configuration", d.configuration(), "values", d.values().stream()
						.map(v -> ElementView.object("featureId", v.featureId(), "feature", v.feature(), "name", v.name(),
								"direction", v.toDesign() ? "toDesign" : "fromDesign", "unit", v.unit(), "value", v.value()))
						.toList());
	}

	private static Object designRow(ModelEvaluator.DesignJudgement d) {
		if (d == null) return null;
		Verdict verdict = d.evaluation().verdict();
		Map<String, Object> out = ElementView.object("verdict",
				verdict == Verdict.UNDETERMINED ? verdict.text() : (Object) (verdict == Verdict.TRUE), "constraints",
				constraints(d.evaluation().constraints()));
		if (d.evaluation().message() != null) out.put("message", d.evaluation().message());
		out.put("elementIds", d.elementIds());
		return out;
	}

	private static Object column(Matrix.Case c) {
		Object tool = c.tool() == null ? null
				: ElementView.object("toolName", c.tool().toolName(), "uri", c.tool().uri());
		return ElementView.object("id", c.id(), "name", c.name(), "qualifiedName", c.qualifiedName(), "tool", tool,
				"variables", c.variables().stream()
						.map(v -> ElementView.object("feature", v.feature(), "name", v.name(), "measure", v.measure(), "startTime",
								v.startTime(), "stopTime", v.stopTime()))
						.toList());
	}

	private static Object row(Matrix.Row r) {
		return ElementView.object("requirementId", r.requirementId(), "reqId", r.reqId(), "name", r.name(), "statement",
				r.statement(), "satisfiedBy", r.satisfiedBy(), "verifiedBy", r.verifiedBy(), "derivedFrom",
				r.derivedFrom(), "refinedBy", r.refinedBy(), "allocatedTo", r.allocatedTo(), "verdict",
				r.verdict().text(), "cells", r.cells().stream().map(cell -> {
					Map<String, Object> out = ElementView.object("caseId", cell.caseId(), "verdict",
							cell.verdict().text(), "constraints", constraints(cell.constraints()));
					if (cell.message() != null) out.put("message", cell.message());
					return out;
				}).toList(), "design", designRow(r.design()));
	}

	private TraceGraph graph(Map<?, ?> body) {
		List<TraceGraph.External> externals = new ArrayList<>();
		if (body.get("external") instanceof List<?> list) {
			for (Object item : list) {
				if (!(item instanceof Map<?, ?> x) || !(x.get("id") instanceof String id)
						|| !(x.get("elementId") instanceof String elementId)) {
					throw ApiException.badRequest("each external item needs 'id' and 'elementId'");
				}
				externals.add(new TraceGraph.External(id, string(x.get("kind")), string(x.get("name")), elementId,
						x.get("relation") == null ? "traces" : string(x.get("relation"))));
			}
		}
		return new TraceGraph(workspace(body), externals);
	}

	private static String string(Object value) {
		return value == null ? null : value.toString();
	}

	private Object thread(Request request) {
		TraceGraph.Result result = graph(request.object()).all();
		return ElementView.object("nodes", nodes(result), "edges", edges(result));
	}

	private Object impact(Request request) {
		Map<?, ?> body = request.object();
		if (!(body.get("id") instanceof String id)) throw ApiException.badRequest("'id' must be a string");
		TraceGraph.Direction direction = switch (String.valueOf(body.get("direction"))) {
			case "downstream" -> TraceGraph.Direction.DOWNSTREAM;
			case "upstream" -> TraceGraph.Direction.UPSTREAM;
			case "both" -> TraceGraph.Direction.BOTH;
			default -> throw ApiException.badRequest("'direction' must be downstream, upstream or both");
		};
		int depth = body.get("depth") instanceof Number n ? Math.max(0, n.intValue()) : Integer.MAX_VALUE;
		TraceGraph.Result result = graph(body).impact(id, direction, depth);
		if (result.nodes().isEmpty()) throw new ApiException(404, "NOT_FOUND", "No thread node with that id");
		return ElementView.object("nodes", nodes(result), "edges", edges(result), "paths", result.paths());
	}

	private static List<Object> nodes(TraceGraph.Result result) {
		return result.nodes().stream().map(n -> (Object) ElementView.object("id", n.id(), "kind", n.kind(), "name",
				n.name(), "qualifiedName", n.qualifiedName())).toList();
	}

	private static List<Object> edges(TraceGraph.Result result) {
		return result.edges().stream().map(e -> (Object) ElementView.object("source", e.source(), "target", e.target(),
				"kind", e.kind(), "relation", e.kind())).toList();
	}

	private Object format(Request request) {
		List<SourceFile> files = Request.files(request.object());
		Workspace workspace = new Workspace(library, files);
		return ElementView.object("files", files.stream().map(f -> {
			boolean broken = workspace.diagnostics.stream()
					.anyMatch(d -> d.code().equals("SYNTAX") && d.file().path.equals(f.path));
			return ElementView.object("path", f.path, "text",
					broken || f.isUsedLibrary() ? f.text : Formatter.format(f.text));
		}).toList());
	}
}
