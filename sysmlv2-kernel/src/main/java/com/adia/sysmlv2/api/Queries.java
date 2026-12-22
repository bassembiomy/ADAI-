package com.adia.sysmlv2.api;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/** The Query, PrimitiveConstraint and CompositeConstraint of the Systems Modeling API. */
final class Queries {
	private static final int MAX_DEPTH = 50;

	private Queries() {
	}

	static List<Map<String, Object>> run(Map<?, ?> query, Iterable<Map<String, Object>> elements) {
		Object where = query.get("where");
		List<?> select = query.get("select") instanceof List<?> list ? list : List.of();
		List<Map<String, Object>> result = new java.util.ArrayList<>();
		for (Map<String, Object> element : elements) {
			if (where != null && !matches(where, element, 0)) continue;
			if (select.isEmpty()) {
				result.add(element);
				continue;
			}
			Map<String, Object> chosen = new LinkedHashMap<>();
			chosen.put("@id", element.get("@id"));
			chosen.put("@type", element.get("@type"));
			for (Object property : select) chosen.put(String.valueOf(property), element.get(property));
			result.add(chosen);
		}
		return result;
	}

	private static boolean matches(Object constraint, Map<String, Object> element, int depth) {
		if (!(constraint instanceof Map<?, ?> map) || depth > MAX_DEPTH) {
			throw ApiException.badRequest("A constraint must be an object");
		}
		if ("CompositeConstraint".equals(map.get("@type"))) {
			if (!(map.get("constraint") instanceof List<?> parts)) {
				throw ApiException.badRequest("A composite constraint needs 'constraint' as a list");
			}
			if ("and".equals(map.get("operator"))) {
				return parts.stream().allMatch(p -> matches(p, element, depth + 1));
			}
			if ("or".equals(map.get("operator"))) {
				return parts.stream().anyMatch(p -> matches(p, element, depth + 1));
			}
			throw ApiException.badRequest("The composite operator must be 'and' or 'or'");
		}
		if (!"PrimitiveConstraint".equals(map.get("@type")) || !(map.get("property") instanceof String property)) {
			throw ApiException.badRequest("A constraint needs a known '@type' and a 'property'");
		}
		boolean result = compare(element.get(property), String.valueOf(map.get("operator")), map.get("value"));
		return Boolean.TRUE.equals(map.get("inverse")) != result;
	}

	private static boolean compare(Object actual, String operator, Object expected) {
		if (operator.equals("=")) {
			if (expected instanceof List<?> any) return any.stream().anyMatch(v -> compare(actual, "=", v));
			if (actual instanceof List<?> items) return items.stream().anyMatch(v -> Objects.equals(v, expected));
			if (actual instanceof Number a && expected instanceof Number b) return a.doubleValue() == b.doubleValue();
			return Objects.equals(actual, expected);
		}
		int order;
		if (actual instanceof Number a && expected instanceof Number b) {
			order = Double.compare(a.doubleValue(), b.doubleValue());
		} else if (actual instanceof String a && expected instanceof String b) {
			order = a.compareTo(b);
		} else {
			return false;
		}
		return switch (operator) {
			case "<" -> order < 0;
			case ">" -> order > 0;
			case "<=" -> order <= 0;
			case ">=" -> order >= 0;
			default -> throw ApiException.badRequest("Unknown operator: " + operator);
		};
	}
}
