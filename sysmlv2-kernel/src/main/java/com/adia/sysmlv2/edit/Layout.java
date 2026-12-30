package com.adia.sysmlv2.edit;

import com.adia.sysmlv2.model.Element;

/** Where members are inserted and removed, following the indentation that is already there. */
public final class Layout {
	/** An insertion and the offset, in the edited file, at which the new member starts. */
	record Insertion(Splice splice, int memberStart) {
	}

	private Layout() {
	}

	/** Moves the offset past the carriage returns that the splice gains in a CRLF file. */
	private static Insertion insertion(String text, Splice splice, int memberStart) {
		if (!text.contains("\r\n")) return new Insertion(splice, memberStart);
		long added = splice.text().substring(0, memberStart - splice.start()).chars().filter(c -> c == '\n').count();
		return new Insertion(splice, memberStart + (int) added);
	}

	static int lineStart(String text, int offset) {
		return text.lastIndexOf('\n', offset - 1) + 1;
	}

	public static String indentAt(String text, int offset) {
		int i = lineStart(text, offset);
		int end = i;
		while (end < text.length() && (text.charAt(end) == ' ' || text.charAt(end) == '\t')) end++;
		return text.substring(i, end);
	}

	private static boolean blank(String text, int from, int to) {
		return text.substring(from, to).isBlank();
	}

	private static String indented(String member, String indent) {
		return indent + member.replace("\n", "\n" + indent);
	}

	/** Appends a member, written without outer indentation, at the end of a file. */
	static Insertion append(String file, String text, String member) {
		String lead = text.isEmpty() || text.endsWith("\n") ? "" : "\n";
		return insertion(text, new Splice(file, text.length(), text.length(), lead + member + "\n"),
				text.length() + lead.length());
	}

	/** Inserts a member into the body of an element, opening a body if it ends in ';'. */
	static Insertion into(Element owner, String member, boolean first) {
		String file = owner.file.path;
		String text = owner.file.text;
		String indent = indentAt(text, owner.start);
		String inner = indent + "\t";
		if (owner.bodyStart < 0) {
			int semicolon = owner.end - 1;
			if (semicolon < 0 || text.charAt(semicolon) != ';') {
				throw Edits.invalid("'" + owner.name + "' cannot have members");
			}
			int from = semicolon;
			while (from > 0 && text.charAt(from - 1) == ' ') from--;
			String body = " {\n" + indented(member, inner) + "\n" + indent + "}";
			return insertion(text, new Splice(file, from, semicolon + 1, body), from + 3 + inner.length());
		}
		boolean multiline = text.substring(owner.bodyStart, owner.bodyEnd).indexOf('\n') >= 0;
		boolean empty = blank(text, owner.bodyStart, owner.bodyEnd);
		if (empty) {
			String body = "\n" + indented(member, inner) + "\n" + indent;
			return insertion(text, new Splice(file, owner.bodyStart, owner.bodyEnd, body),
					owner.bodyStart + 1 + inner.length());
		}
		// A result expression must stay last.
		if (first || owner.expression != null) return atStart(owner, member, inner, multiline);
		int line = lineStart(text, owner.bodyEnd);
		if (blank(text, line, owner.bodyEnd) && line > owner.bodyStart) {
			return insertion(text, new Splice(file, line, line, indented(member, inner) + "\n"), line + inner.length());
		}
		if (multiline) {
			return insertion(text, new Splice(file, owner.bodyEnd, owner.bodyEnd, "\n" + indented(member, inner)
					+ "\n" + indent), owner.bodyEnd + 1 + inner.length());
		}
		String lead = Character.isWhitespace(text.charAt(owner.bodyEnd - 1)) ? "" : " ";
		return insertion(text, new Splice(file, owner.bodyEnd, owner.bodyEnd, lead + member.replace("\n", "\n" + indent)
				+ " "), owner.bodyEnd + lead.length());
	}

	private static Insertion atStart(Element owner, String member, String inner, boolean multiline) {
		String file = owner.file.path;
		String text = owner.file.text;
		int at = owner.bodyStart;
		if (multiline) {
			return insertion(text, new Splice(file, at, at, "\n" + indented(member, inner)), at + 1 + inner.length());
		}
		return insertion(text, new Splice(file, at, at, " " + member), at + 1);
	}

	/** The range to cut to remove [start, end): its whole line when nothing else is on it. */
	public static int[] removalRange(String text, int start, int end) {
		Splice splice = removal("", text, start, end);
		return new int[] { splice.start(), splice.end() };
	}

	/** Removes an element, with its whole line when nothing else is on it. */
	static Splice removal(Element e) {
		return removal(e.file.path, e.file.text, e.start, e.end);
	}

	/** Removes a member, and the body around it when a body was opened for it: the reverse of {@link #into}. */
	static Splice dropped(Element member) {
		Element owner = member.owner;
		String text = member.file.text;
		if (owner.bodyStart >= 0 && blank(text, owner.bodyStart, member.start) && blank(text, member.end, owner.bodyEnd)
				&& text.substring(owner.bodyStart, member.start).indexOf('\n') >= 0) {
			int from = owner.bodyStart - 1;
			while (from > 0 && text.charAt(from - 1) == ' ') from--;
			return new Splice(member.file.path, from, owner.bodyEnd + 1, ";");
		}
		return removal(member);
	}

	static Splice removal(String file, String text, int start, int end) {
		int line = lineStart(text, start);
		int next = text.indexOf('\n', end);
		int lineEnd = next < 0 ? text.length() : next;
		if (blank(text, line, start) && blank(text, end, lineEnd)) {
			return new Splice(file, line, next < 0 ? text.length() : next + 1, "");
		}
		int to = end;
		if (to < text.length() && text.charAt(to) == ' ') to++;
		return new Splice(file, start, to, "");
	}
}
