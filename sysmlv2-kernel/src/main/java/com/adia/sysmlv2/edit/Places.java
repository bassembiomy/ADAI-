package com.adia.sysmlv2.edit;

import java.util.List;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.LineEnds;

/**
 * Where the expression of a field stands, or will stand: {@code set} and the prediction in a field use the same place.
 * A writer of one of these fields builds its splice here.
 */
public final class Places {
	/** text[start, end) of the file becomes prefix + what is typed + suffix. */
	public record Place(String file, int start, int end, String prefix, String suffix) {
	}

	/** Stands for what is typed while the splice is built. */
	private static final String MARKER = "\u0001";

	private Places() {
	}

	/** The place of the field, or null when the notation has none. */
	public static Place of(Element element, String field) {
		Splice splice;
		try {
			splice = splice(element, field, MARKER);
		} catch (ApiException e) {
			return null;
		}
		if (splice == null) return null;
		String text = LineEnds.like(element.file.text, splice.text());
		int at = text.indexOf(MARKER);
		return new Place(splice.file(), splice.start(), splice.end(), text.substring(0, at), text.substring(at + 1));
	}

	static Splice splice(Element e, String field, String written) {
		return switch (field) {
			case "value" -> value(e, written);
			case "expression" -> expression(e, written);
			case "condition" -> condition(e, written);
			case "guard" -> guard(e, written);
			case "until" -> extra(e, "until", e.end, " until ", ";", written);
			case "newValue" -> extra(e, "newValue", -1, "", "", written);
			case "loopOver" -> extra(e, "in", -1, "", "", written);
			case "via" -> extra(e, "via", after(e, "sends", "send", "accept"), " via ", "", written);
			case "to" -> extra(e, "to", after(e, "via", "sends", "send"), " to ", "", written);
			case "terminates" -> extra(e, "terminates", after(e, "terminate"), " ", "", written);
			case "sends" -> end(e, "item", after(e, "send"), written);
			case "assigned" -> end(e, "target", -1, written);
			default -> null;
		};
	}

	private static Splice over(Element e, int start, int end, String text) {
		return new Splice(e.file.path, start, end, text);
	}

	static Splice value(Element e, String written) {
		Element.FeatureValue current = e.value;
		if (current != null) return over(e, current.expr.start, current.expr.end, written);
		// 'satisfy requirement r = x by y', 'state s = x parallel', 'flow f = x of T from a to b': the value stands
		// before these words.
		for (String word : List.of("by", "parallel", "of", "from")) {
			Element.Mark behind = e.mark(word);
			if (behind != null && !(word.equals("parallel") && e.metaclass.equals("ExhibitStateUsage"))) {
				return over(e, behind.start(), behind.start(), "= " + written + " ");
			}
		}
		int at = headEnd(e);
		boolean spaced = at > 0 && e.file.text.charAt(at - 1) == ' ';
		if (e.bodyStart >= 0) return over(e, at, at, (spaced ? "" : " ") + "= " + written + " ");
		return over(e, at, at, " = " + written);
	}

	/** Position just before the body or the terminating semicolon. */
	static int headEnd(Element e) {
		int at = e.bodyStart >= 0 ? e.bodyStart - 1 : e.end - 1;
		String text = e.file.text;
		if (at < 0 || at >= text.length() || text.charAt(at) != '{' && text.charAt(at) != ';') {
			throw Edits.invalid("this element cannot take that property");
		}
		return at;
	}

	/** The element whose expression the field 'expression' shows: a requirement's first unnamed requirement. */
	static Element holder(Element e) {
		if (e.expression != null) return e;
		return e.children.stream().filter(c -> "require".equals(c.role) && c.expression != null).findFirst().orElse(null);
	}

	static Splice expression(Element e, String written) {
		Element holder = holder(e);
		if (holder != null) return over(holder, holder.expression.start, holder.expression.end, written);
		boolean requirement = e.metaclass.contains("Requirement") || e.metaclass.startsWith("Concern")
				|| e.metaclass.startsWith("Viewpoint");
		return Layout.into(e, requirement ? "require constraint { " + written + " }" : written, false).splice();
	}

	private static Splice condition(Element e, String written) {
		if (e.expression != null) return over(e, e.expression.start, e.expression.end, written);
		Element.Mark loop = e.mark("loop");
		return loop == null ? null : over(e, loop.start(), loop.end(), "while " + written);
	}

	private static Splice guard(Element e, String written) {
		if (e.expression != null) return over(e, e.expression.start, e.expression.end, written);
		Element.Mark next = e.mark("effect") != null ? e.mark("effect") : e.mark("then");
		return next == null ? null : over(e, next.start(), next.start(), "if " + written + " ");
	}

	/** The expression written inside a clause of the element, or null. */
	public static Expr within(Element e, String clause) {
		Element.Mark mark = e.mark(clause);
		if (mark == null) return null;
		for (Expr x : e.extraExpressions) {
			if (x.start >= mark.start() && x.end <= mark.end()) return x;
		}
		return null;
	}

	private static int after(Element e, String... clauses) {
		for (String clause : List.of(clauses)) {
			Element.Mark mark = e.mark(clause);
			if (mark != null) return mark.end();
		}
		return -1;
	}

	private static Splice extra(Element e, String clause, int at, String before, String behind, String written) {
		Expr x = within(e, clause);
		if (x != null) return over(e, x.start, x.end, written);
		return at < 0 ? null : over(e, at, at, before + written + behind);
	}

	private static Splice end(Element e, String role, int at, String written) {
		for (Element.End end : e.ends) {
			if (end.role.equals(role) && end.expr != null) return over(e, end.expr.start, end.expr.end, written);
		}
		return at < 0 ? null : over(e, at, at, " " + written);
	}
}
