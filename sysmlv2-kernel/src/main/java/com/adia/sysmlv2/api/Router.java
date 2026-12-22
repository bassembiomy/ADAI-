package com.adia.sysmlv2.api;

import java.util.HashMap;
import java.util.Map;
import java.util.function.Function;

/** Exact method and path routing. */
final class Router {
	private final Map<String, Map<String, Function<Request, Object>>> routes = new HashMap<>();

	void add(String method, String path, Function<Request, Object> handler) {
		routes.computeIfAbsent(path, k -> new HashMap<>()).put(method, handler);
	}

	Function<Request, Object> find(String method, String path) {
		Map<String, Function<Request, Object>> methods = routes.get(path);
		if (methods == null) throw new ApiException(404, "NOT_FOUND", "No such route");
		Function<Request, Object> handler = methods.get(method);
		if (handler == null) throw new ApiException(405, "METHOD_NOT_ALLOWED", "Method not allowed");
		return handler;
	}
}
