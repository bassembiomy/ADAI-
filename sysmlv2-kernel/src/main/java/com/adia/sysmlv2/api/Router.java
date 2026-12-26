package com.adia.sysmlv2.api;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

/** Method and path routing; a '{name}' segment of a route matches any one segment. */
final class Router {
	private record Route(String method, String[] segments, Function<Request, Object> handler) {
	}

	/** A handler with the values of the path parameters. */
	record Match(Function<Request, Object> handler, Map<String, String> params) {
	}

	private final List<Route> routes = new ArrayList<>();
	private final String prefix;

	Router() {
		this("/");
	}

	/** A router that takes only the routes below the prefix; every other route does not exist in it. */
	Router(String prefix) {
		this.prefix = prefix;
	}

	void add(String method, String path, Function<Request, Object> handler) {
		if (!path.startsWith(prefix)) return;
		routes.add(new Route(method, path.split("/"), handler));
	}

	/** Segments are decoded one by one, so an encoded slash never changes the route. */
	Match find(String method, String rawPath) {
		String[] segments = rawPath.split("/");
		for (int i = 0; i < segments.length; i++) {
			try {
				segments[i] = URLDecoder.decode(segments[i].replace("+", "%2B"), StandardCharsets.UTF_8);
			} catch (IllegalArgumentException e) {
				throw ApiException.badRequest("Malformed path");
			}
		}
		boolean known = false;
		for (Route route : routes) {
			Map<String, String> params = match(route.segments, segments);
			if (params == null) continue;
			if (route.method.equals(method)) return new Match(route.handler, params);
			known = true;
		}
		if (known) throw new ApiException(405, "METHOD_NOT_ALLOWED", "Method not allowed");
		throw new ApiException(404, "NOT_FOUND", "No such route");
	}

	private static Map<String, String> match(String[] route, String[] path) {
		if (route.length != path.length) return null;
		Map<String, String> params = new HashMap<>();
		for (int i = 0; i < route.length; i++) {
			if (route[i].startsWith("{")) params.put(route[i].substring(1, route[i].length() - 1), path[i]);
			else if (!route[i].equals(path[i])) return null;
		}
		return params;
	}
}
