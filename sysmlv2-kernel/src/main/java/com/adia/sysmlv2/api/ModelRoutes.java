package com.adia.sysmlv2.api;

import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

import com.adia.sysmlv2.Version;
import com.adia.sysmlv2.edit.EditEngine;
import com.adia.sysmlv2.edit.EditResult;
import com.adia.sysmlv2.edit.LibraryExtract;
import com.adia.sysmlv2.form.QuantityCatalogue;
import com.adia.sysmlv2.library.Library;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Workspace;
import com.adia.sysmlv2.resolve.WorkspaceCache;
import com.adia.sysmlv2.validate.Advice;
import com.adia.sysmlv2.validate.SyntaxRepairs;
import com.adia.sysmlv2.validate.Validator;

/** The /adia/v1 routes that read models: health, catalogue, library browsing and analysis. */
final class ModelRoutes {
	private final Library library;
	private final EditEngine editor;
	private final ElementView libraryView;
	private final Map<String, Element> byId = new HashMap<>();

	private final WorkspaceCache cache;

	ModelRoutes(Library library, WorkspaceCache cache) {
		this.cache = cache;
		this.library = library;
		this.editor = new EditEngine(library);
		this.libraryView = new ElementView(library.elements());
		library.elements().forEach(e -> byId.put(e.id, e));
	}

	void register(Router router) {
		router.add("GET", "/adia/v1/health", this::health);
		router.add("GET", "/adia/v1/kinds", request -> KindCatalogue.asJson());
		router.add("GET", "/adia/v1/quantities", request -> QuantityCatalogue.asJson(library));
		router.add("GET", "/adia/v1/rules", request -> Advice.entries().stream()
				.map(a -> ElementView.object("code", a.code(), "title", a.title(), "category", a.category(), "reason",
						a.reason(), "fix", a.fix()))
				.toList());
		router.add("GET", "/adia/v1/library", this::browse);
		router.add("GET", "/adia/v1/library/search", this::search);
		router.add("POST", "/adia/v1/analyze", this::analyze);
		router.add("POST", "/adia/v1/edit", this::edit);
		router.add("POST", "/adia/v1/library/extract", this::extract);
	}

	private Object health(Request request) {
		return ElementView.object("status", "ok", "version", Version.NUMBER, "java", Runtime.version().toString(),
				"libraryFiles", library.fileCount(), "libraryElements", library.elements().size(), "libraryDiagnostics",
				library.diagnostics().stream().map(ElementView::diagnostic).toList(), "libraryErrata",
				library.errata().stream()
						.map(x -> ElementView.object("element", x.element(), "published", x.published(), "corrected",
								x.corrected(), "reason", x.reason(), "source", x.source()))
						.toList());
	}

	private Object browse(Request request) {
		String parentId = request.query().get("parentId");
		List<Element> elements;
		if (parentId == null) {
			elements = library.roots().stream().flatMap(root -> root.children.stream()).toList();
		} else {
			Element parent = byId.get(parentId);
			if (parent == null) throw new ApiException(404, "NOT_FOUND", "No such library element");
			elements = parent.children;
		}
		return page(elements);
	}

	private Object search(Request request) {
		String typed = request.query().getOrDefault("q", "");
		String q = typed.toLowerCase(Locale.ROOT);
		String metaclass = request.query().get("metaclass");
		int limit = limit(request.query().get("limit"));
		return page(library.elements().stream().filter(e -> e.name != null)
				.filter(e -> metaclass == null || metaclass.isEmpty() || e.metaclass.equals(metaclass))
				.filter(e -> e.name.toLowerCase(Locale.ROOT).contains(q))
				// The best first, before the cut; the sort keeps the library order of equals.
				.sorted(Comparator.<Element>comparingInt(e -> rank(e.name, typed))
						.thenComparingInt(e -> e.name.length()))
				.limit(limit).toList());
	}

	/** Equal, begins with as typed, begins with in any case, contains. */
	private static int rank(String name, String typed) {
		if (name.equalsIgnoreCase(typed)) return 0;
		if (name.startsWith(typed)) return 1;
		return name.regionMatches(true, 0, typed, 0, typed.length()) ? 2 : 3;
	}

	private static int limit(String value) {
		if (value == null) return 50;
		try {
			return Math.max(1, Math.min(500, Integer.parseInt(value)));
		} catch (NumberFormatException e) {
			throw ApiException.badRequest("'limit' must be a number");
		}
	}

	private Object page(List<Element> elements) {
		return ElementView.object("elements", elements.stream().map(libraryView::element).toList());
	}

	private Object edit(Request request) {
		Map<?, ?> body = request.object();
		if (!(body.get("op") instanceof Map<?, ?> op)) throw ApiException.badRequest("'op' must be an object");
		EditResult result = editor.apply(Request.files(body), op);
		Map<String, Object> out = ElementView.object("files",
				result.files().stream().map(f -> ElementView.object("path", f.path, "text", f.text)).toList());
		out.putAll(analysis(result.workspace(), false));
		cache.put(result.files(), result.workspace());
		if (result.createdId() != null) out.put("createdId", result.createdId());
		if (result.idMap() != null) out.put("idMap", result.idMap());
		if (result.elementId() != null) out.put("elementId", result.elementId());
		return out;
	}

	private Object extract(Request request) {
		Map<?, ?> body = request.object();
		if (!(body.get("elementId") instanceof String id)) throw ApiException.badRequest("'elementId' must be a string");
		return LibraryExtract.run(library, Request.files(body), id);
	}

	private static Map<String, Object> analysis(Workspace workspace, boolean method) {
		Validator.validate(workspace, method);
		new SyntaxRepairs(workspace).run();
		ElementView view = new ElementView(workspace.elements, workspace.resolver);
		return ElementView.object("elements", workspace.elements.stream().map(view::element).toList(), "diagnostics",
				workspace.diagnostics.stream().map(ElementView::diagnostic).toList());
	}

	private Object analyze(Request request) {
		Map<?, ?> body = request.object();
		boolean method = body.get("checks") instanceof List<?> checks && checks.contains("method");
		List<SourceFile> files = Request.files(body);
		Workspace workspace = new Workspace(library, files);
		Map<String, Object> out = analysis(workspace, method);
		cache.put(files, workspace);
		return out;
	}
}
