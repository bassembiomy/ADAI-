package com.adia.sysmlv2.form;

import java.util.LinkedHashMap;
import java.util.Map;

/** Builds JSON objects with their keys in the order given. */
final class Json {
	private Json() {
	}

	static Map<String, Object> object(Object... keysAndValues) {
		Map<String, Object> out = new LinkedHashMap<>();
		for (int i = 0; i < keysAndValues.length; i += 2) out.put((String) keysAndValues[i], keysAndValues[i + 1]);
		return out;
	}
}
