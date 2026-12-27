package com.adia.sysmlv2.json;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class JsonReader {
	private static final int MAX_DEPTH = 100;
	private static final Pattern NUMBER = Pattern.compile("-?(0|[1-9]\\d*)(\\.\\d+)?([eE][+-]?\\d+)?");

	private final String text;
	private int pos;

	JsonReader(String text) {
		this.text = text;
	}

	Object document() {
		Object value = value(0);
		space();
		if (pos < text.length()) throw fail("unexpected text after the value");
		return value;
	}

	private JsonException fail(String message) {
		return new JsonException("Invalid JSON at offset " + pos + ": " + message);
	}

	private void space() {
		while (pos < text.length() && " \t\r\n".indexOf(text.charAt(pos)) >= 0) pos++;
	}

	private boolean accept(char c) {
		space();
		if (pos >= text.length() || text.charAt(pos) != c) return false;
		pos++;
		return true;
	}

	private void expect(char c) {
		if (!accept(c)) throw fail("expected '" + c + "'");
	}

	private Object value(int depth) {
		if (depth > MAX_DEPTH) throw fail("nesting is too deep");
		space();
		if (pos >= text.length()) throw fail("unexpected end");
		char c = text.charAt(pos);
		if (c == '{') return object(depth);
		if (c == '[') return array(depth);
		if (c == '"') return string();
		if (literal("true")) return Boolean.TRUE;
		if (literal("false")) return Boolean.FALSE;
		if (literal("null")) return null;
		return number();
	}

	private boolean literal(String word) {
		if (!text.startsWith(word, pos)) return false;
		pos += word.length();
		return true;
	}

	private Object number() {
		Matcher m = NUMBER.matcher(text).region(pos, text.length());
		if (!m.lookingAt()) throw fail("unexpected character");
		pos = m.end();
		if (m.group(2) == null && m.group(3) == null && m.group().length() < 19) return Long.valueOf(m.group());
		return Double.valueOf(m.group());
	}

	private Map<String, Object> object(int depth) {
		Map<String, Object> map = new LinkedHashMap<>();
		expect('{');
		if (accept('}')) return map;
		do {
			space();
			if (pos >= text.length() || text.charAt(pos) != '"') throw fail("expected a property name");
			String key = string();
			expect(':');
			map.put(key, value(depth + 1));
		} while (accept(','));
		expect('}');
		return map;
	}

	private List<Object> array(int depth) {
		List<Object> list = new ArrayList<>();
		expect('[');
		if (accept(']')) return list;
		do list.add(value(depth + 1));
		while (accept(','));
		expect(']');
		return list;
	}

	private String string() {
		pos++;
		StringBuilder out = new StringBuilder();
		while (pos < text.length()) {
			char c = text.charAt(pos++);
			if (c == '"') return paired(out);
			if (c < 0x20) throw fail("control character in string");
			if (c != '\\') {
				out.append(c);
				continue;
			}
			if (pos >= text.length()) break;
			char escape = text.charAt(pos++);
			switch (escape) {
				case '"', '\\', '/' -> out.append(escape);
				case 'b' -> out.append('\b');
				case 'f' -> out.append('\f');
				case 'n' -> out.append('\n');
				case 'r' -> out.append('\r');
				case 't' -> out.append('\t');
				case 'u' -> out.append(unicode());
				default -> throw fail("unknown escape");
			}
		}
		throw fail("unterminated string");
	}

	/** Half a surrogate pair is not a character and could not be written back as UTF-8. */
	private String paired(StringBuilder out) {
		for (int i = 0; i < out.length(); i++) {
			char c = out.charAt(i);
			if (Character.isHighSurrogate(c) && i + 1 < out.length() && Character.isLowSurrogate(out.charAt(i + 1))) i++;
			else if (Character.isSurrogate(c)) throw fail("unpaired surrogate");
		}
		return out.toString();
	}

	private char unicode() {
		if (pos + 4 > text.length()) throw fail("short unicode escape");
		int code = 0;
		for (int i = 0; i < 4; i++) {
			int digit = Character.digit(text.charAt(pos++), 16);
			if (digit < 0) throw fail("bad unicode escape");
			code = code * 16 + digit;
		}
		return (char) code;
	}
}
