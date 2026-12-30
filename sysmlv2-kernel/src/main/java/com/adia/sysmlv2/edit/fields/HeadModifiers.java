package com.adia.sysmlv2.edit.fields;

import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Splice;
import com.adia.sysmlv2.model.Element;

/** Writes characteristics written before the keyword. */
final class HeadModifiers implements FieldWriter {
	/** The order of the words before the keyword; every other clause comes behind them. */
	private static final Map<String, Integer> ORDER = Map.of("visibility", 0, "variant", 1, "direction", 2, "derived",
			3, "abstract", 4, "variation", 4, "constant", 5, "reference", 6, "end", 7, "individual", 8);

	@Override
	public Set<String> fields() {
		return Set.of("abstract", "reference", "derived", "constant", "variation", "variant", "end", "individual",
				"portion", "return", "direction", "visibility");
	}

	private static int rank(String clause) {
		return switch (clause) {
			case "portion" -> 9;
			case "keywords" -> 10;
			default -> ORDER.getOrDefault(clause, 11);
		};
	}

	/** Where the word of this clause goes: before the first clause that has to follow it. */
	static int position(Element e, String clause) {
		int rank = clause.equals("return") ? 1 : rank(clause);
		int at = -1;
		for (Element.Mark mark : e.marks) {
			boolean behind = rank(mark.clause()) > rank && !mark.clause().equals("body");
			if (behind && (at < 0 || mark.start() < at)) at = mark.start();
		}
		return at >= 0 ? at : e.start;
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		Element e = edit.element;
		String field = edit.field;
		return switch (field) {
			case "direction", "visibility", "portion" -> word(edit, e, field, e.mark(field), edit.string());
			case "return" -> word(edit, e, field, "return".equals(e.role) ? e.mark("role") : null,
					edit.yes() ? "return" : "");
			case "reference" -> word(edit, e, field, e.mark(field), edit.yes() ? "ref" : "");
			default -> word(edit, e, field, e.mark(field), edit.yes() ? field : "");
		};
	}

	/** Writes, replaces or removes (empty) one word of the prefix. */
	private static List<Splice> word(FieldEdit edit, Element e, String clause, Element.Mark written, String word) {
		if (written != null) {
			return List.of(word.isEmpty() ? HeadNaming.cut(edit, written.start(), written.end())
					: edit.replace(written.start(), written.end(), word));
		}
		if (word.isEmpty()) return List.of();
		int at = position(e, clause);
		return List.of(edit.replace(at, at, word + " "));
	}
}
