package com.adia.sysmlv2.model;

import java.util.LinkedHashMap;
import java.util.Map;

/** Reads the literal values of an element's metadata annotations. */
public final class Annotations {
	private Annotations() {
	}

	/** The values of an element's metadata of a library type, or null if it has none. */
	public static Map<String, Object> values(Element owner, String type) {
		for (Element child : owner.children) {
			if (!child.metaclass.startsWith("Metadata") || child.types.isEmpty()
					|| !child.types.get(0).simpleName().equals(type)) continue;
			return of(child);
		}
		return null;
	}

	/** The literal values written in one metadata annotation. */
	public static Map<String, Object> of(Element metadata) {
		Map<String, Object> values = new LinkedHashMap<>();
		for (Element feature : metadata.children) {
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
}
