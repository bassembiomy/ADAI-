package com.adia.sysmlv2.edit.fields;

import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.Splice;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;

/**
 * Where a part of the declaration (name, short name, typing, ...) of an element goes, found by the marks of its
 * clauses. A short form that has no place for it, such as 'connect a to b', is written in its long form.
 */
final class Declaration {
	/** Clauses after which a further clause of the declaration can stand. */
	private static final Set<String> HEAD = Set.of("keyword", "role", "assert", "negated", "name", "shortName",
			"typedBy", "specializes", "redefines", "references", "crosses", "multiplicity", "ordered", "nonunique");

	private Declaration() {
	}

	/** The position behind the declaration as written, or -1. */
	static int end(Element e) {
		int end = -1;
		for (Element.Mark mark : e.marks) {
			if (HEAD.contains(mark.clause())) end = Math.max(end, mark.end());
		}
		return end;
	}

	static int start(Element e, String... clauses) {
		int start = -1;
		for (String clause : clauses) {
			Element.Mark mark = e.mark(clause);
			if (mark != null && (start < 0 || mark.start() < start)) start = mark.start();
		}
		return start;
	}

	private static boolean connector(Element e) {
		return switch (e.metaclass) {
			case "ConnectionUsage", "InterfaceUsage", "AllocationUsage", "BindingConnectorAsUsage", "FlowUsage",
					"SuccessionFlowUsage" -> true;
			default -> false;
		};
	}

	/**
	 * The splice that adds {@code part} to a short form of a connector or succession, which is written long by it;
	 * null when the element is not such a short form.
	 */
	static Splice lengthened(FieldEdit edit, Element e, String part) {
		Element.Mark keyword = e.mark("keyword");
		// 'render x;' takes no further clause, 'render rendering ::> x' does.
		if (keyword == null && e.role != null && !e.references.isEmpty()) return referring(edit, e, part);
		if (e.metaclass.equals("SuccessionAsUsage") || e.metaclass.equals("TransitionUsage")) {
			return keyword != null ? null : succession(edit, e, part);
		}
		if (!connector(e) || e.ends.isEmpty() || e.declaredName != null) return null;
		if (keyword == null) {
			int at = start(e, "connect");
			return at < 0 ? null : edit.replace(at, at, "binding " + part + " ");
		}
		String word = edit.text().substring(keyword.start(), keyword.end());
		if (word.equals("connect") || word.equals("allocate")) {
			String kind = word.equals("connect") ? "connection " : "allocation ";
			return edit.replace(keyword.start(), keyword.start(), kind + part + " ");
		}
		if (word.equals("interface") && e.mark("connect") == null) {
			return edit.replace(keyword.end(), keyword.end(), " " + part + " connect");
		}
		boolean flow = e.metaclass.endsWith("FlowUsage") && e.mark("from") == null && e.mark("of") == null
				&& end(e) == keyword.end();
		return flow ? edit.replace(keyword.end(), keyword.end(), " " + part + " from") : null;
	}

	private static Splice referring(FieldEdit edit, Element e, String part) {
		Element.Mark written = e.mark("references");
		String word = word(e);
		int at = e.references.get(0).start();
		if (written == null || written.start() != at || word.isEmpty()) return null;
		return edit.replace(at, at + edit.text().substring(at, e.references.get(0).end()).length(),
				word + " ::> " + edit.text().substring(at, e.references.get(0).end()) + " " + part);
	}

	/** The kind keyword of an element that is written without it. */
	private static String word(Element e) {
		return switch (e.metaclass) {
			case "PerformActionUsage" -> "action";
			case "ExhibitStateUsage" -> "state";
			case "IncludeUseCaseUsage" -> "use case";
			case "EventOccurrenceUsage" -> "occurrence";
			case "AssertConstraintUsage", "ConstraintUsage" -> "constraint";
			case "SatisfyRequirementUsage", "RequirementUsage" -> "requirement";
			case "ConcernUsage" -> "concern";
			case "RenderingUsage" -> "rendering";
			default -> "";
		};
	}

	private static Splice succession(FieldEdit edit, Element e, String part) {
		String kind = (e.metaclass.equals("TransitionUsage") ? "transition " : "succession ") + part + " ";
		int first = start(e, "first");
		if (first >= 0) return edit.replace(first, first, kind);
		int at = start(e, "accept", "guard", "effect", "then");
		String source = source(edit, e);
		if (e.mark("else") != null || at < 0 || source == null || inline(e)) {
			throw edit.refuse("This step follows the one before it in a form that has no place for that. "
					+ "Write it as 'first a then b' to say more about it.");
		}
		return edit.replace(at, at, kind + "first " + source + " ");
	}

	/** The step before, which the short form leaves unsaid. */
	private static String source(FieldEdit edit, Element e) {
		for (Element.End end : e.ends) {
			if (!end.role.equals("source")) continue;
			if (end.element != null) return end.element.name == null ? null : edit.name(end.element.name);
			return end.ref == null ? null : end.ref.text;
		}
		return null;
	}

	/** 'then decide d;': the target is declared behind the word 'then'. */
	private static boolean inline(Element e) {
		return e.ends.stream().anyMatch(x -> x.role.equals("target") && x.element != null && x.ref == null);
	}

	/**
	 * An element that stands for another one and is written without name, as 'perform a;' or 'variant x;': its name
	 * makes it 'perform action n ::> a;'. Null when the element is not such a short form.
	 */
	static Splice named(FieldEdit edit, Element e, String part) {
		List<Ref> refs = e.references;
		Element.Mark written = e.mark("references");
		if (refs.isEmpty() || e.declaredName != null || e.declaredShortName != null
				|| written != null && written.start() != refs.get(0).start()) return null;
		String kind = e.mark("keyword") != null || word(e).isEmpty() ? "" : word(e) + " ";
		int at = refs.get(0).start();
		return edit.replace(at, at, kind + part + " ::> ");
	}

	/** Adds a name or short name to an element that has neither clause yet. */
	static Splice identification(FieldEdit edit, Element e, String part) {
		Splice splice = named(edit, e, part);
		if (splice == null) splice = lengthened(edit, e, part);
		if (splice != null) return splice;
		if ("variant".equals(e.role) && !e.references.isEmpty() && e.mark("references") == null) {
			int at = e.references.get(0).start();
			return edit.replace(at, at, part + " ::> ");
		}
		int at = -1;
		for (String clause : List.of("keyword", "role", "assert", "negated", "shortName")) {
			Element.Mark mark = e.mark(clause);
			if (mark != null) at = Math.max(at, mark.end());
		}
		// 'entry;' has no keyword, and a name alone would name another action instead.
		if (e.mark("keyword") == null && ("entry".equals(e.role) || "do".equals(e.role) || "exit".equals(e.role))) {
			part = "action " + part;
		}
		if (e.metaclass.equals("MetadataUsage") && !e.types.isEmpty() && e.mark("typedBy") != null
				&& e.mark("typedBy").start() == e.types.get(0).start()) {
			part = part + " :";
		}
		if (at >= 0) return edit.replace(at, at, " " + part);
		// A bare '/* ... */' is named as 'comment n /* ... */'.
		if (e.metaclass.equals("Comment")) part = "comment " + part;
		at = start(e, "typedBy", "specializes", "redefines", "references", "multiplicity", "value", "text");
		if (at < 0) throw edit.refuse("This element has no place for a name");
		return edit.replace(at, at, part + " ");
	}
}
