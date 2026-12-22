package com.adia.sysmlv2.json;

import java.util.List;
import java.util.Map;

/** Minimal strict JSON: maps, lists, strings, longs, doubles, booleans and null. */
public final class Json {
	private Json() {
	}

	public static Object parse(String text) {
		return new JsonReader(text).document();
	}

	public static String write(Object value) {
		StringBuilder out = new StringBuilder(1024);
		write(out, value);
		return out.toString();
	}

	private static void write(StringBuilder out, Object value) {
		if (value == null) {
			out.append("null");
		} else if (value instanceof String s) {
			string(out, s);
		} else if (value instanceof Double d) {
			out.append(Double.isFinite(d) ? d.toString() : "null");
		} else if (value instanceof Number || value instanceof Boolean) {
			out.append(value);
		} else if (value instanceof Map<?, ?> map) {
			out.append('{');
			boolean first = true;
			for (Map.Entry<?, ?> entry : map.entrySet()) {
				if (!first) out.append(',');
				first = false;
				string(out, String.valueOf(entry.getKey()));
				out.append(':');
				write(out, entry.getValue());
			}
			out.append('}');
		} else if (value instanceof List<?> list) {
			out.append('[');
			for (int i = 0; i < list.size(); i++) {
				if (i > 0) out.append(',');
				write(out, list.get(i));
			}
			out.append(']');
		} else {
			throw new IllegalArgumentException("Not a JSON value: " + value.getClass());
		}
	}

	private static void string(StringBuilder out, String s) {
		out.append('"');
		for (int i = 0; i < s.length(); i++) {
			char c = s.charAt(i);
			switch (c) {
				case '"' -> out.append("\\\"");
				case '\\' -> out.append("\\\\");
				case '\n' -> out.append("\\n");
				case '\r' -> out.append("\\r");
				case '\t' -> out.append("\\t");
				default -> {
					boolean lone = Character.isSurrogate(c) && !(Character.isHighSurrogate(c) && i + 1 < s.length()
							&& Character.isLowSurrogate(s.charAt(i + 1)));
					if (c < 0x20 || lone && !(Character.isLowSurrogate(c) && i > 0
							&& Character.isHighSurrogate(s.charAt(i - 1)))) {
						out.append(String.format("\\u%04x", (int) c));
					} else {
						out.append(c);
					}
				}
			}
		}
		out.append('"');
	}
}
