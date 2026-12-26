package com.adia.sysmlv2.api;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.json.Json;
import com.adia.sysmlv2.json.JsonException;
import com.adia.sysmlv2.model.SourceFile;

/** A parsed request: query parameters and, on demand, the JSON body. */
public record Request(String path, Map<String, String> params, Map<String, String> query, String body) {
	static Request of(String path, Map<String, String> params, String rawQuery, String body) {
		Map<String, String> query = new HashMap<>();
		if (rawQuery != null) {
			for (String pair : rawQuery.split("&")) {
				int equals = pair.indexOf('=');
				if (equals > 0) query.put(decode(pair.substring(0, equals)), decode(pair.substring(equals + 1)));
			}
		}
		return new Request(path, params, query, body);
	}

	String param(String name) {
		return params.get(name);
	}

	private static String decode(String s) {
		try {
			return URLDecoder.decode(s, StandardCharsets.UTF_8);
		} catch (IllegalArgumentException e) {
			throw ApiException.badRequest("Malformed query string");
		}
	}

	Map<?, ?> object() {
		try {
			if (Json.parse(body) instanceof Map<?, ?> map) return map;
			throw ApiException.badRequest("The body must be a JSON object");
		} catch (JsonException e) {
			throw ApiException.badRequest(e.getMessage());
		}
	}

	/** The 'files' property: [{path, text}] with distinct paths. */
	static List<SourceFile> files(Map<?, ?> body) {
		if (!(body.get("files") instanceof List<?> list)) throw ApiException.badRequest("'files' must be an array");
		List<SourceFile> files = new ArrayList<>(list.size());
		Set<String> paths = new HashSet<>();
		for (Object item : list) {
			if (!(item instanceof Map<?, ?> file) || !(file.get("path") instanceof String path)
					|| !(file.get("text") instanceof String text)) {
				throw ApiException.badRequest("Each file needs a string 'path' and 'text'");
			}
			if (!paths.add(path)) throw ApiException.badRequest("Duplicate file path: " + path);
			files.add(new SourceFile(path, text));
		}
		return files;
	}
}
