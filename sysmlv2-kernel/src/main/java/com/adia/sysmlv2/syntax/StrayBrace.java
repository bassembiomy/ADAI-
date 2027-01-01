package com.adia.sysmlv2.syntax;

import java.util.List;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Repair;
import com.adia.sysmlv2.model.SourceFile;

/**
 * A '}' that closes nothing. It is usually right where it stands, and the mistake is an earlier one that closed a body
 * too soon; the indentation shows which.
 */
public final class StrayBrace {
	private StrayBrace() {
	}

	/** The message naming the body closed too soon, or null when the indentation points at none. */
	static Diagnostic of(SourceFile file, Element root, Token stray) {
		Element closed = closedEarly(file, root, stray.start());
		if (closed == null) return null;
		int line = file.position(closed.bodyEnd)[0];
		String who = closed.declaredName != null ? "'" + closed.declaredName + "'"
				: "the body opened on line " + file.position(closed.start)[0];
		return Diagnostic.error("SYNTAX", "this '}' closes nothing: " + who + " was already closed on line " + line, file,
				stray.start(), stray.end(), null)
				.withFix("Remove the '}' on line " + line + " if " + who + " is meant to go on, or remove this one.")
				.withRepairs(List.of(removal(file, SureRepairs.EARLIER_BRACE + line, closed.bodyEnd),
						removal(file, SureRepairs.THIS_BRACE, stray.start())));
	}

	/** The first body before the stray brace whose '}' starts a line indented unlike the line that opened it. */
	private static Element closedEarly(SourceFile file, Element e, int before) {
		Element first = null;
		for (Element child : e.children) {
			Element found = closedEarly(file, child, before);
			if (found != null && (first == null || found.bodyEnd < first.bodyEnd)) first = found;
		}
		if (e.bodyEnd >= 0 && e.bodyEnd < before && e.bodyEnd < file.text.length() && file.text.charAt(e.bodyEnd) == '}'
				&& startsLine(file.text, e.bodyEnd) && indent(file.text, e.bodyEnd) != indent(file.text, e.start)
				&& (first == null || e.bodyEnd < first.bodyEnd)) first = e;
		return first;
	}

	private static int lineStart(String text, int at) {
		return text.lastIndexOf('\n', at - 1) + 1;
	}

	private static int indent(String text, int at) {
		int start = lineStart(text, at);
		int i = start;
		while (i < text.length() && (text.charAt(i) == ' ' || text.charAt(i) == '\t')) i++;
		return i - start;
	}

	private static boolean startsLine(String text, int at) {
		return lineStart(text, at) + indent(text, at) == at;
	}

	/** The whole line goes with a brace that is alone on it. */
	private static Repair removal(SourceFile file, String label, int at) {
		int from = lineStart(file.text, at);
		int next = file.text.indexOf('\n', at);
		int to = next < 0 ? file.text.length() : next + 1;
		boolean alone = startsLine(file.text, at) && file.text.substring(at + 1, to).isBlank();
		return Repair.replace(label, file, alone ? from : at, alone ? to : at + 1, "");
	}
}
