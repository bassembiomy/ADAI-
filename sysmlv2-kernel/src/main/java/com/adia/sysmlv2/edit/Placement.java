package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.resolve.Workspace;
import com.adia.sysmlv2.validate.Validator;

/** What operations that place whole elements share: where they go, which is which afterwards, and what is refused. */
final class Placement {
	private Placement() {
	}

	static ApiException refused(String code, String message, String reason, String fix) {
		return new ApiException(422, code, message, Map.of("reason", reason, "fix", fix), Map.of());
	}

	/** True when only space stands before the element on its line, and only space or a comment behind it. */
	static boolean ownLines(Element e) {
		String text = e.file.text;
		if (!text.substring(Layout.lineStart(text, e.start), e.start).isBlank()) return false;
		String rest = text.substring(e.end, lineEnd(text, e.end)).strip();
		return rest.isEmpty() || rest.startsWith("//");
	}

	static int lineEnd(String text, int offset) {
		int at = text.indexOf('\n', offset);
		return at < 0 ? text.length() : at;
	}

	/** The element's text without the indentation of its first line, ready to be inserted elsewhere. */
	static String member(Element e) {
		String text = e.file.text;
		String indent = Layout.indentAt(text, e.start);
		return text.substring(e.start, e.end).replace("\n" + indent, "\n").replace("\r\n", "\n");
	}

	/** Inserts a member right behind a sibling: on a line of its own when the sibling has one. */
	static Layout.Insertion behind(Element sibling, String member) {
		String text = sibling.file.text;
		String lead;
		int at;
		String written = member;
		if (ownLines(sibling)) {
			String indent = Layout.indentAt(text, sibling.start);
			at = lineEnd(text, sibling.end);
			if (at > 0 && text.charAt(at - 1) == '\r') at--;
			lead = "\n" + indent;
			written = member.replace("\n", "\n" + indent);
		} else {
			at = sibling.end;
			lead = " ";
		}
		int start = at + lead.length() + (text.contains("\r\n") && lead.startsWith("\n") ? 1 : 0);
		return new Layout.Insertion(new Splice(sibling.file.path, at, at, lead + written), start);
	}

	/** Pairs the listed subtrees with each other, and everything else by its position. */
	static Map<Element, Element> pairs(Snapshot before, Snapshot after, List<Element> olds, List<Element> news) {
		Map<Element, Element> result = new IdentityHashMap<>();
		Set<Element> oldTrees = Collections.newSetFromMap(new IdentityHashMap<>());
		Set<Element> newTrees = Collections.newSetFromMap(new IdentityHashMap<>());
		for (int i = 0; i < olds.size(); i++) {
			List<Element> a = subtree(olds.get(i));
			List<Element> b = subtree(news.get(i));
			References.pair(a, b, result);
			oldTrees.addAll(a);
			newTrees.addAll(b);
		}
		References.pair(before.all.stream().filter(x -> !oldTrees.contains(x)).toList(),
				after.all.stream().filter(x -> !newTrees.contains(x)).toList(), result);
		return result;
	}

	static List<Element> subtree(Element root) {
		List<Element> out = new ArrayList<>();
		Elements.walk(root, true, out::add);
		return out;
	}

	/** Unfinished text has no reliable places, so nothing is moved around in it. */
	static void requireParsed(Snapshot snapshot, Element... elements) {
		for (Diagnostic d : snapshot.workspace.diagnostics) {
			for (Element e : elements) {
				if (e != null && d.code().equals("SYNTAX") && d.file() == e.file) {
					throw refused("SYNTAX", "the file has a syntax error", "Its text is not finished.",
							"Correct the syntax errors of the file first.");
				}
			}
		}
	}

	/** Refuses a change after which the validator reports an error it did not report before. */
	static void requireNoNewError(Snapshot before, Snapshot after, String code) {
		Map<String, Integer> old = new HashMap<>();
		for (Diagnostic d : errors(before.workspace)) old.merge(d.code(), 1, Integer::sum);
		for (Diagnostic d : errors(after.workspace)) {
			if (old.merge(d.code(), -1, Integer::sum) < 0) {
				throw refused(code, d.message(), "The model would have an error it does not have now.",
						d.fix() != null ? d.fix() : "Change what the message names first, or choose another place.");
			}
		}
	}

	/** The errors with the validator's rules, which the workspace does not keep. */
	private static List<Diagnostic> errors(Workspace workspace) {
		List<Diagnostic> kept = new ArrayList<>(workspace.diagnostics);
		Validator.validate(workspace);
		List<Diagnostic> found = workspace.diagnostics.stream().filter(d -> d.severity().equals("error")).toList();
		workspace.diagnostics.clear();
		workspace.diagnostics.addAll(kept);
		return found;
	}
}
