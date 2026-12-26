package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;

/** Changes one property of an element, or the whole body. */
final class SetOp {
	private static final Pattern CLAUSE_WORD = Pattern
			.compile("(:>>|:>|::>|:|defined\\s+by|typed\\s+by|specializes|subsets|redefines)\\s*$");

	private final EditContext context;
	private Element element;
	private String text;
	private String file;

	SetOp(EditContext context) {
		this.context = context;
	}

	private void select(Map<?, ?> op) {
		element = context.target(op, "id");
		text = element.file.text;
		file = element.file.path;
	}

	EditResult run(Map<?, ?> op) {
		select(op);
		String field = Edits.requiredString(op, "field");
		Object raw = op.get("value");
		return switch (field) {
			case "typedBy", "specializes", "redefines" -> clause(field, raw);
			case "shortName" -> shortName(string(raw));
			case "doc" -> commit(doc(string(raw)));
			case "value" -> commit(value(string(raw)));
			case "multiplicity" -> commit(multiplicity(string(raw)));
			case "direction" -> commit(keyword(string(raw), List.of("in", "out", "inout"), element.direction));
			case "visibility" -> commit(keyword(string(raw), List.of("public", "private", "protected"),
					writtenVisibility()));
			case "abstract" -> commit(abstractness(raw));
			case "reference" -> commit(referential(raw));
			case "expression" -> commit(expression(string(raw)));
			default -> throw Edits.invalid("unknown field '" + field + "'");
		};
	}

	/** Field values are text; null clears; booleans and numbers are taken literally. */
	private static String string(Object raw) {
		if (raw == null) return "";
		if (raw instanceof String s) return s.strip();
		if (raw instanceof Boolean || raw instanceof Number) return raw.toString();
		throw Edits.invalid("'value' must be text");
	}

	/** Applies the splices and checks that nothing outside the element changed. */
	private EditResult commit(List<Splice> splices) {
		Snapshot after = context.apply(splices);
		Element now = after.all.get(context.before.ordinal(element));
		EditContext.requireUnchanged(context.before, element, after, now);
		return EditContext.result(after, null, null);
	}

	private List<Splice> one(int start, int end, String replacement) {
		return List.of(new Splice(file, start, end, replacement));
	}

	private Splice erase(int start, int end) {
		int from = start;
		while (from > 0 && text.charAt(from - 1) == ' ') from--;
		return new Splice(file, from, end, "");
	}

	private EditResult shortName(String name) {
		if (element.shortNameStart >= 0) {
			if (!name.isEmpty()) return new RenameOp(context).shortName(element, name);
			int open = text.lastIndexOf('<', element.shortNameStart);
			int close = text.indexOf('>', element.shortNameEnd) + 1;
			if (close < text.length() && text.charAt(close) == ' ') close++;
			return commit(one(open, close, ""));
		}
		if (name.isEmpty()) return commit(List.of());
		int at = element.nameStart >= 0 ? element.nameStart : element.typingStart;
		if (at < 0) throw Edits.invalid("this element has no place for a short name");
		return commit(one(at, at, "<" + new Fragments(file).name(name) + "> "));
	}

	private List<Splice> doc(String doc) {
		Element existing = element.children.stream().filter(c -> c.metaclass.equals("Documentation")).findFirst()
				.orElse(null);
		if (existing == null) {
			return doc.isEmpty() ? List.of()
					: List.of(Layout.into(element, "doc " + Fragments.comment(doc), true).splice());
		}
		if (doc.isEmpty()) return List.of(Layout.removal(existing));
		int open = text.indexOf("/*", existing.start);
		int close = text.indexOf("*/", open + 2) + 2;
		String indent = Layout.indentAt(text, existing.start);
		return one(open, close, Fragments.comment(doc).replace("\n", "\n" + indent));
	}

	/** Position just before the body or the terminating semicolon. */
	private int headEnd() {
		int at = element.bodyStart >= 0 ? element.bodyStart - 1 : element.end - 1;
		if (at < 0 || text.charAt(at) != '{' && text.charAt(at) != ';') {
			throw Edits.invalid("this element cannot take that property");
		}
		return at;
	}

	private List<Splice> value(String value) {
		Element.FeatureValue current = element.value;
		if (value.isEmpty()) {
			return current == null ? List.of() : List.of(erase(current.start, current.end));
		}
		String expression = new Fragments(file).expression(value);
		if (current != null) {
			String operator = current.kind.equals("default") ? "default = " : current.kind + " ";
			return one(current.start, current.end, operator + expression);
		}
		int at = headEnd();
		boolean spaced = at > 0 && text.charAt(at - 1) == ' ';
		if (element.bodyStart >= 0) return one(at, at, (spaced ? "" : " ") + "= " + expression + " ");
		return one(at, at, " = " + expression);
	}

	private List<Splice> multiplicity(String value) {
		Element.Multiplicity current = element.multiplicity;
		if (value.isEmpty()) return current == null ? List.of() : List.of(erase(current.start, current.end));
		String written = "[" + Fragments.multiplicity(value) + "]";
		if (current != null) return one(current.start, current.end, written);
		int at = element.nameEnd >= 0 ? element.nameEnd : element.typingEnd;
		if (at < 0) throw Edits.invalid("this element has no place for a multiplicity");
		return one(at, at, written);
	}

	private String writtenVisibility() {
		for (String word : List.of("public", "private", "protected")) {
			if (text.startsWith(word, element.start)) return word;
		}
		return null;
	}

	/** Adds, replaces or removes one of a group of exclusive prefix keywords. */
	private List<Splice> keyword(String value, List<String> allowed, String current) {
		if (!value.isEmpty() && !allowed.contains(value)) throw Edits.invalid("'" + value + "' is not allowed");
		int limit = element.nameStart >= 0 ? element.nameStart : element.end;
		if (current != null) {
			Matcher matcher = Pattern.compile("\\b" + current + "\\b ?").matcher(text).region(element.start, limit);
			if (matcher.find()) {
				return one(matcher.start(), matcher.end(), value.isEmpty() ? "" : value + " ");
			}
		}
		if (value.isEmpty()) return List.of();
		int at = element.start;
		String visibility = writtenVisibility();
		if (visibility != null && !allowed.contains(visibility)) at += visibility.length() + 1;
		return one(at, at, value + " ");
	}

	private List<Splice> abstractness(Object raw) {
		boolean wanted = Boolean.TRUE.equals(raw) || "true".equals(raw);
		if (wanted == element.isAbstract) return List.of();
		return keyword(wanted ? "abstract" : "", List.of("abstract"), element.isAbstract ? "abstract" : null);
	}

	/** Prefix words the grammar wants before {@code ref}. */
	private static final Pattern BEFORE_REF = Pattern.compile(
			"(?:(?:public|private|protected|variant|in|out|inout|derived|abstract|variation|constant)\\s+)*");

	/** Writes or removes the word {@code ref}, which makes a usage referential instead of composite. */
	private List<Splice> referential(Object raw) {
		boolean wanted = Boolean.TRUE.equals(raw) || "true".equals(raw);
		if (!element.metaclass.endsWith("Usage") || element.metaclass.equals("ReferenceUsage") || element.role != null) {
			throw Edits.invalid("only a usage such as a part or an item can be changed between composite and ref");
		}
		Matcher before = BEFORE_REF.matcher(text).region(element.start, element.end);
		int at = before.lookingAt() ? before.end() : element.start;
		Matcher word = Pattern.compile("ref\\s+").matcher(text).region(at, element.end);
		boolean written = word.lookingAt();
		if (wanted == written) return List.of();
		return wanted ? one(at, at, "ref ") : one(at, word.end(), "");
	}

	private List<Splice> expression(String value) {
		Element holder = element;
		if (element.expression == null) {
			holder = element.children.stream().filter(c -> "require".equals(c.role) && c.expression != null)
					.findFirst().orElse(null);
		}
		if (value.isEmpty()) {
			if (holder == null) return List.of();
			return holder == element ? List.of(erase(holder.expression.start, holder.expression.end))
					: List.of(Layout.removal(holder));
		}
		String written = new Fragments(file).expression(value);
		if (holder != null) return one(holder.expression.start, holder.expression.end, written);
		boolean requirement = element.metaclass.contains("Requirement") || element.metaclass.startsWith("Concern")
				|| element.metaclass.startsWith("Viewpoint");
		String member = requirement ? "require constraint { " + written + " }" : written;
		return List.of(Layout.into(element, member, false).splice());
	}

	/* ---- typing, specialization, redefinition ---- */

	private List<Ref> clauseRefs(String field) {
		return switch (field) {
			case "typedBy" -> element.types;
			case "specializes" -> element.specializes;
			default -> element.redefines;
		};
	}

	private EditResult clause(String field, Object raw) {
		boolean clear = raw == null || "".equals(raw) || raw instanceof List<?> list && list.isEmpty();
		List<Ref> current = clauseRefs(field);
		for (int qualification = 0; qualification <= 1; qualification++) {
			Operands operands = new Operands(context, element.owner, file, qualification);
			List<Splice> splices = clauseSplices(field, current, clear ? null : operands.list(raw));
			Snapshot after = context.apply(splices);
			Element now = after.all.get(context.before.ordinal(element));
			EditContext.requireUnchanged(context.before, element, after, now);
			if (clear || operands.resolvedWithin(now)) return EditContext.result(after, null, null);
		}
		throw Edits.refused("UNRESOLVED", "a chosen element cannot be referenced from here");
	}

	private List<Splice> clauseSplices(String field, List<Ref> current, String written) {
		String word = field.equals("typedBy") ? ":" : field.equals("specializes") ? ":>" : ":>>";
		if (current.isEmpty()) {
			if (written == null) return List.of();
			int at = element.typingEnd;
			if (at < 0) at = element.multiplicity != null ? element.multiplicity.end : element.nameEnd;
			if (at < 0) throw Edits.invalid("this element has no place for that clause");
			return one(at, at, " " + word + " " + written);
		}
		int start = current.get(0).start();
		if (start > 0 && text.charAt(start - 1) == '~') start--;
		int end = current.get(current.size() - 1).end();
		requireAlone(field, start, end);
		if (written != null) return one(start, end, written);
		Matcher matcher = CLAUSE_WORD.matcher(text).region(element.start, start);
		if (!matcher.find()) throw Edits.invalid("the clause cannot be removed");
		return List.of(erase(matcher.start(), end));
	}

	/** References of one kind written in several clauses cannot be replaced as one span. */
	private void requireAlone(String field, int start, int end) {
		List<Ref> others = new ArrayList<>(element.references);
		for (String other : List.of("typedBy", "specializes", "redefines")) {
			if (!other.equals(field)) others.addAll(clauseRefs(other));
		}
		if (others.stream().anyMatch(r -> r.start() >= start && r.start() < end)) {
			throw Edits.invalid("edit the text: the clauses are interleaved");
		}
	}

	/* ---- bodies ---- */

	EditResult replaceBody(Map<?, ?> op) {
		select(op);
		if (!(op.get("text") instanceof String body)) throw Edits.invalid("'text' must be a string");
		List<Splice> splices;
		if (element.bodyStart >= 0) {
			splices = one(element.bodyStart, element.bodyEnd, body);
		} else {
			int at = headEnd();
			splices = one(at, at + 1, " {" + body + "}");
		}
		Snapshot after = context.apply(splices);
		Element now = after.all.get(context.before.ordinal(element));
		if (now.bodyStart < 0 || now.bodyEnd - now.bodyStart != body.length()) {
			throw Edits.invalid("the text does not stay inside the body");
		}
		EditContext.requireUnchanged(context.before, element, after, now);
		return EditContext.result(after, null, null);
	}
}
