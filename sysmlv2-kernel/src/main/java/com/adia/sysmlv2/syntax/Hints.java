package com.adia.sysmlv2.syntax;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.model.Repair;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.model.Words;

/** The repair for a syntax error, from what was expected, what was found and what stands before it. */
final class Hints {
	/** Keywords most likely meant by a misspelled word, the more common first. */
	private static final List<String> COMMON = List.of("part", "def", "attribute", "port", "item", "action", "state",
			"package", "requirement", "constraint", "connection", "interface", "import", "private", "public",
			"specializes", "subsets", "redefines", "transition", "first", "then", "accept", "entry", "connect", "bind",
			"flow", "satisfy", "verify", "subject", "actor", "objective", "require", "assume", "perform", "exhibit",
			"abstract", "enum", "doc");

	private final SourceFile file;
	private final List<Token> tokens;
	private final Set<String> reserved;

	Hints(SourceFile file, List<Token> tokens, Set<String> reserved) {
		this.file = file;
		this.tokens = tokens;
		this.reserved = reserved;
	}

	/** The repair, or null for the general one. */
	String fix(Token found, String message) {
		int at = indexOf(found);
		int before = previous(at);
		Token prev = before < 0 ? null : tokens.get(before);
		String expected = message.contains(" but found ") ? message.substring(0, message.indexOf(" but found "))
				: message;
		String shown = found.kind() == Token.Kind.EOF ? "the end of the file" : "'" + found.text() + "'";
		String after = prev == null ? "" : " after '" + prev.text() + "'";
		if (expected.equals("unterminated comment")) return "Close the comment with '*/'.";
		if (found.kind() == Token.Kind.INVALID && (found.text().startsWith("'") || found.text().startsWith("\""))) {
			return "Close the quoted text with " + (found.text().startsWith("'") ? "a \"'\"." : "'\"'.");
		}
		if (expected.startsWith("expected '}'") && found.kind() == Token.Kind.EOF) return brace();
		String keyword = misspelled(before, found);
		if (keyword != null) return keyword;
		return switch (expected) {
			case "expected ';' or '{'" -> prev == null ? null
					: "Put ';'" + after + " to end it, or '{ ... }' to give it a body"
							+ (found.is("}") || found.kind() == Token.Kind.EOF ? "." : "; " + shown + " cannot follow it.");
			case "expected a member" -> found.kind() == Token.Kind.SYMBOL ? "Remove the extra " + shown
					+ (prev == null || prev.text().equals(found.text()) ? "." : after + ".")
					: "Remove " + shown + " or write a complete member, such as 'part wheel : Wheel;'.";
			case "unexpected token" -> found.is("}")
					? "Remove this '}', which closes nothing, or add the '{' that is missing before it."
					: "Remove " + shown + after + ".";
			case "unexpected text" -> "Remove " + shown + " and what follows it.";
			case "expected a name" -> reserved.contains(found.text())
					? shown + " is a reserved word: choose another name, or write it in quotes."
					: "Write a name" + after + ", before " + shown + ".";
			case "expected an expression" -> "Write a value or a condition" + after + ", for example 'x > 1'.";
			case "expected a definition keyword" -> "Name the kind before 'def', for example 'part def Car;'.";
			case "nothing precedes this succession" -> "Name where it starts: 'first a then b;'.";
			case "entry, do and exit belong in a state body" -> "Move it into the body of a 'state'.";
			case "modifier is repeated or out of order" -> "Write each modifier once, in the order direction, "
					+ "'derived', 'abstract', 'constant', 'ref'; here " + shown + " is repeated or late.";
			default -> expected.startsWith("expected '")
					? "Add " + expected.substring("expected ".length()) + after + ", before " + shown + "."
					: null;
		};
	}

	/** Changes of the text that may repair the error; they are only offered once tried. */
	List<Repair> guesses(Token found, String message) {
		int before = previous(indexOf(found));
		if (before < 0) return List.of();
		Token prev = tokens.get(before);
		String expected = message.contains(" but found ") ? message.substring(0, message.indexOf(" but found "))
				: message;
		Token wrong = prev;
		String keyword = opens(before) && found.kind() == Token.Kind.NAME ? near(prev) : null;
		if (keyword == null && prev.kind() == Token.Kind.NAME) {
			wrong = found;
			keyword = near(found);
		}
		if (keyword != null) {
			return List.of(Repair.replace("Replace '" + wrong.text() + "' with '" + keyword + "'", file, wrong.start(),
					wrong.end(), keyword));
		}
		if (expected.equals("expected ';' or '{'")) {
			return List.of(Repair.replace("Add ';' after '" + prev.text() + "'", file, prev.end(), prev.end(), ";"));
		}
		if (expected.equals("expected a member") && found.is(";")) {
			return List.of(Repair.replace("Remove the extra ';'", file, found.start(), found.end(), ""));
		}
		return List.of();
	}

	/** True if the token stands where a member starts, or after a keyword. */
	private boolean opens(int at) {
		int earlier = previous(at);
		return earlier < 0 || tokens.get(earlier).is(";") || tokens.get(earlier).is("{") || tokens.get(earlier).is("}")
				|| reserved.contains(tokens.get(earlier).text());
	}

	private int indexOf(Token t) {
		int low = 0;
		int high = tokens.size() - 1;
		while (low < high) {
			int middle = (low + high) / 2;
			if (tokens.get(middle).start() < t.start()) low = middle + 1;
			else high = middle;
		}
		return low;
	}

	private int previous(int at) {
		for (int i = at - 1; i >= 0; i--) {
			if (tokens.get(i).kind() != Token.Kind.COMMENT) return i;
		}
		return -1;
	}

	/** A word that stands where a keyword belongs and differs from one by a letter or two. */
	private String misspelled(int before, Token found) {
		if (before < 0) return null;
		Token prev = tokens.get(before);
		if (opens(before) && found.kind() == Token.Kind.NAME) {
			String word = near(prev);
			if (word != null) return "Write '" + word + "' instead of '" + prev.text() + "'.";
		}
		if (prev.kind() == Token.Kind.NAME) {
			String word = near(found);
			if (word != null) return "Write '" + word + "' instead of '" + found.text() + "'.";
		}
		return null;
	}

	private String near(Token t) {
		String word = t.text();
		if (t.kind() != Token.Kind.NAME || word.length() < 3 || reserved.contains(word)) return null;
		int allowed = word.length() < 7 ? 1 : 2;
		List<String> candidates = new ArrayList<>(COMMON);
		reserved.stream().sorted().forEach(candidates::add);
		String best = null;
		for (String keyword : candidates) {
			if (keyword.length() < 3 || !reserved.contains(keyword)
					|| Math.abs(keyword.length() - word.length()) > allowed) continue;
			int distance = Words.distance(word, keyword);
			if (distance <= allowed) {
				best = keyword;
				allowed = distance - 1;
			}
		}
		return best;
	}

	/** Which '{' was left open: one closed by a '}' indented less than its line, else the innermost open. */
	private String brace() {
		Deque<Token> open = new ArrayDeque<>();
		Token suspect = null;
		for (Token t : tokens) {
			if (t.is("{")) {
				open.push(t);
			} else if (t.is("}") && !open.isEmpty()) {
				Token opening = open.pop();
				if (suspect == null && indent(t) < indent(opening)) suspect = opening;
			}
		}
		if (suspect == null) suspect = open.peek();
		if (suspect == null) return "Add the missing '}' at the end.";
		int before = previous(indexOf(suspect));
		String owner = before < 0 ? "" : " after '" + tokens.get(before).text() + "'";
		return "Add the missing '}': the '{'" + owner + " on line " + file.position(suspect.start())[0]
				+ " is not closed.";
	}

	private int indent(Token t) {
		int start = file.text.lastIndexOf('\n', t.start()) + 1;
		int i = start;
		while (i < file.text.length() && (file.text.charAt(i) == ' ' || file.text.charAt(i) == '\t')) i++;
		return i - start;
	}
}
