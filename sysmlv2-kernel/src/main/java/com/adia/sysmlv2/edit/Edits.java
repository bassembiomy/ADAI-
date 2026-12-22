package com.adia.sysmlv2.edit;

import java.util.Map;

import com.adia.sysmlv2.api.ApiException;

/** Refusals of an edit: always 422, and nothing is changed. */
final class Edits {
	private Edits() {
	}

	static ApiException refused(String code, String message) {
		return new ApiException(422, code, message);
	}

	static ApiException invalid(String message) {
		return refused("INVALID_EDIT", message);
	}

	static String requiredString(Map<?, ?> op, String key) {
		if (op.get(key) instanceof String s && !s.isEmpty()) return s;
		throw ApiException.badRequest("'" + key + "' must be a non-empty string");
	}

	static String optionalString(Map<?, ?> op, String key) {
		Object value = op.get(key);
		if (value == null) return null;
		if (value instanceof String s) return s;
		throw ApiException.badRequest("'" + key + "' must be a string");
	}
}
