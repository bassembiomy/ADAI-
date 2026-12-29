package com.adia.sysmlv2.api;

import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.form.Forms;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.WorkspaceCache;

/** The routes of the property form. */
final class FormRoutes {
	private final WorkspaceCache cache;

	FormRoutes(WorkspaceCache cache) {
		this.cache = cache;
	}

	void register(Router router) {
		router.add("POST", "/adia/v1/form", this::form);
	}

	private Object form(Request request) {
		Map<?, ?> body = request.object();
		List<SourceFile> files = Request.files(body);
		String id = text(body, "id");
		String ownerId = text(body, "ownerId");
		String kind = text(body, "kind");
		if (kind != null && id != null) throw ApiException.badRequest("Give either 'id' or 'kind', not both");
		if (kind == null && ownerId != null) throw ApiException.badRequest("'kind' is missing");
		return cache.with(files, workspace -> kind == null ? Forms.of(workspace, id) : Forms.draft(workspace, ownerId, kind));
	}

	private static String text(Map<?, ?> body, String key) {
		Object value = body.get(key);
		if (value == null || value instanceof String) return (String) value;
		throw ApiException.badRequest("'" + key + "' must be a string");
	}
}
