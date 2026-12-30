package com.adia.sysmlv2.edit.fields;

import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.Splice;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;

/** The values of the connector and behavior fields as they arrive, and the text they stand beside. */
final class BehaviorValues {
	private BehaviorValues() {
	}

	/* ---- shapes ---- */

	/** Text without its outer space; null is empty. */
	static String text(FieldEdit edit, Object value) {
		if (value == null) return "";
		if (value instanceof String s) return s.strip();
		if (value instanceof Number) return value.toString();
		throw edit.refuse("'" + edit.field + "' must be text");
	}

	static String part(FieldEdit edit, Map<?, ?> value, String key) {
		return text(edit, value.get(key));
	}

	static Map<?, ?> object(FieldEdit edit, Object value) {
		if (value == null) return null;
		if (value instanceof Map<?, ?> map) return map;
		throw edit.refuse("'" + edit.field + "' must be an object or null");
	}

	static List<?> list(FieldEdit edit, Object value) {
		if (value == null) return List.of();
		if (value instanceof List<?> list) return list;
		throw edit.refuse("'" + edit.field + "' must be a list");
	}

	static boolean yes(FieldEdit edit) {
		if (Boolean.TRUE.equals(edit.value) || "true".equals(edit.value)) return true;
		if (Boolean.FALSE.equals(edit.value) || "false".equals(edit.value)) return false;
		throw edit.refuse("'" + edit.field + "' must be true or false");
	}

	/* ---- references ---- */

	/** True when a reference value names something. */
	static boolean given(Object ref) {
		if (ref instanceof Map<?, ?> map) return filled(map.get("name")) || filled(map.get("targetId"));
		return filled(ref);
	}

	private static boolean filled(Object value) {
		return value instanceof String s && !s.isBlank();
	}

	/** A reference value as notation: its name as written, or else the shortest name of the element with its id. */
	static String reference(FieldEdit edit, Object ref, Element scope) {
		if (!(ref instanceof Map<?, ?> map)) return edit.reference(ref, scope);
		boolean conjugated = Boolean.TRUE.equals(map.get("conjugated"));
		if (filled(map.get("name"))) {
			String name = ((String) map.get("name")).strip();
			return edit.reference(conjugated && !name.startsWith("~") ? "~" + name : name, scope);
		}
		return (conjugated ? "~" : "") + edit.reference(map.get("targetId"), scope);
	}

	/** True when the value names what is written there now. */
	static boolean names(Object wanted, Ref current, Element declared) {
		Object name = wanted instanceof Map<?, ?> map ? map.get("name") : wanted;
		Object id = wanted instanceof Map<?, ?> map ? map.get("targetId") : wanted;
		if (current != null) {
			if (filled(name)) return ((String) name).strip().equals(current.text);
			return current.target != null && current.target.id.equals(id);
		}
		if (declared == null) return false;
		if (filled(name)) return ((String) name).strip().equals(declared.name);
		return declared.id.equals(id) || declared.name == null && !filled(id);
	}

	/* ---- text ---- */

	/** The first offset at or after {@code at} that is neither space nor comment. */
	static int skip(String text, int at) {
		int i = at;
		while (i < text.length()) {
			if (Character.isWhitespace(text.charAt(i))) {
				i++;
			} else if (text.startsWith("/*", i)) {
				int close = text.indexOf("*/", i + 2);
				i = close < 0 ? text.length() : close + 2;
			} else if (text.startsWith("//", i)) {
				int close = text.indexOf('\n', i);
				i = close < 0 ? text.length() : close;
			} else {
				break;
			}
		}
		return i;
	}

	/** Writes words as a clause of their own at {@code at}, one space apart from what is around them. */
	static Splice clause(FieldEdit edit, int at, String words) {
		String text = edit.text();
		if (at > 0 && Character.isWhitespace(text.charAt(at - 1))) return edit.replace(at, at, words + " ");
		return edit.replace(at, at, " " + words + (at < text.length() && text.charAt(at) == '{' ? " " : ""));
	}

	/** True when something is written inside the body of the element. */
	static boolean hasContent(Element e) {
		return e.bodyStart >= 0 && !e.file.text.substring(e.bodyStart, e.bodyEnd).isBlank();
	}

	static boolean isState(Element e) {
		return e != null && (e.metaclass.equals("StateDefinition") || e.metaclass.equals("StateUsage")
				|| e.metaclass.equals("ExhibitStateUsage"));
	}
}
