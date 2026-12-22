package com.adia.sysmlv2.edit;

/**
 * Re-indents by brace depth with tabs. Only leading white space outside comments changes, so the
 * meaning of the text cannot.
 */
public final class Formatter {
	private int depth;
	private boolean inComment;
	/** Last character of code seen, to tell a continued declaration from a new one. */
	private char last = ';';

	private Formatter() {
	}

	public static String format(String text) {
		Formatter formatter = new Formatter();
		String[] lines = text.split("\n", -1);
		StringBuilder out = new StringBuilder(text.length());
		for (int i = 0; i < lines.length; i++) {
			if (i > 0) out.append('\n');
			out.append(formatter.line(lines[i]));
		}
		return out.toString();
	}

	private String line(String line) {
		if (inComment) {
			scan(line);
			return line;
		}
		String code = line.stripLeading();
		if (code.isEmpty()) return line.endsWith("\r") ? "\r" : "";
		int level = depth;
		if (code.startsWith("}")) level--;
		else if (";{}".indexOf(last) < 0) level++;
		scan(code);
		return "\t".repeat(Math.max(0, level)) + code;
	}

	private void scan(String line) {
		char quote = 0;
		for (int i = 0; i < line.length(); i++) {
			char c = line.charAt(i);
			if (inComment) {
				if (line.startsWith("*/", i)) {
					inComment = false;
					i++;
					// A closed comment body ends its member.
					last = ';';
				}
			} else if (quote != 0) {
				if (c == '\\') i++;
				else if (c == quote) quote = 0;
			} else if (line.startsWith("//", i)) {
				return;
			} else if (line.startsWith("/*", i)) {
				inComment = true;
				i++;
			} else if (!Character.isWhitespace(c)) {
				if (c == '"' || c == '\'') quote = c;
				else if (c == '{') depth++;
				else if (c == '}') depth--;
				last = c;
			}
		}
	}
}
