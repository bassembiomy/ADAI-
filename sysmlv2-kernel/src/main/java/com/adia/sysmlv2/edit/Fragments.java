package com.adia.sysmlv2.edit;

import java.util.regex.Pattern;

import com.adia.sysmlv2.model.Ids;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.syntax.Keywords;
import com.adia.sysmlv2.syntax.Parsers;

/**
 * Turns caller input into notation text. Every fragment is parsed as exactly the construct it must
 * be, so it cannot close a body, open a comment or add elements.
 */
final class Fragments {
	private static final Pattern MULTIPLICITY = Pattern
			.compile("(\\*|\\d+|[A-Za-z_][\\w:]*)(\\s*\\.\\.\\s*(\\*|\\d+|[A-Za-z_][\\w:]*))?");
	private static final int MAX_NAME = 1000;

	private final boolean kerml;

	Fragments(String file) {
		this.kerml = file.endsWith(".kerml");
	}

	private SourceFile source(String text) {
		return new SourceFile(kerml ? "fragment.kerml" : "fragment.sysml", text);
	}

	String name(String name) {
		if (name.isEmpty() || name.length() > MAX_NAME) throw Edits.invalid("a name must have 1 to 1000 characters");
		for (int i = 0; i < name.length(); i++) {
			char c = name.charAt(i);
			if (c < 32 && c != '\t' && c != '\n' && c != '\r') throw Edits.invalid("a name has a control character");
		}
		boolean reserved = (kerml ? Keywords.KERML : Keywords.SYSML).contains(name);
		return reserved ? "'" + name + "'" : Ids.quote(name);
	}

	static String string(String value) {
		return '"' + value.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "\\r")
				.replace("\t", "\\t") + '"';
	}

	String expression(String text) {
		String plain = withoutComments(text);
		if (Parsers.expression(source(plain)) == null) throw Edits.invalid("not an expression: " + text);
		return plain;
	}

	String reference(String text) {
		String plain = withoutComments(text);
		boolean conjugated = plain.startsWith("~");
		Ref ref = Parsers.reference(source(conjugated ? plain.substring(1) : plain));
		if (ref == null) throw Edits.invalid("not a name: " + text);
		return plain;
	}

	/** Returns the bounds without brackets. */
	static String multiplicity(String text) {
		String inner = text.strip();
		if (inner.startsWith("[") && inner.endsWith("]")) inner = inner.substring(1, inner.length() - 1).strip();
		if (!MULTIPLICITY.matcher(inner).matches()) throw Edits.invalid("not a multiplicity: " + text);
		return inner;
	}

	static String comment(String text) {
		if (text.contains("*/")) throw Edits.invalid("documentation cannot contain '*/'");
		String clean = text.strip().replace("\r\n", "\n");
		if (!clean.contains("\n")) return "/* " + clean + " */";
		return "/*\n * " + clean.replace("\n", "\n * ") + "\n */";
	}

	private static String withoutComments(String text) {
		String plain = text.strip();
		if (plain.isEmpty()) throw Edits.invalid("the text is empty");
		char quote = 0;
		for (int i = 0; i < plain.length(); i++) {
			char c = plain.charAt(i);
			if (quote != 0) {
				if (c == '\\') i++;
				else if (c == quote) quote = 0;
			} else if (c == '"' || c == '\'') {
				quote = c;
			} else if (plain.startsWith("//", i) || plain.startsWith("/*", i)) {
				throw Edits.invalid("comments are not allowed here");
			}
		}
		return plain;
	}
}
