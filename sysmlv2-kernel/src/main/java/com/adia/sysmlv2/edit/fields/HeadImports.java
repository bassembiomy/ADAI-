package com.adia.sysmlv2.edit.fields;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Splice;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;

/** Writes packages, imports, exposes, aliases, dependencies and annotated elements. */
final class HeadImports implements FieldWriter {
	@Override
	public Set<String> fields() {
		return Set.of("packageKind", "target", "importScope", "importAll", "recursive", "filters", "clients",
				"suppliers", "about");
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		Element e = edit.element;
		return switch (edit.field) {
			case "packageKind" -> packageKind(edit, e);
			case "target" -> List.of(edit.replace(e.target.start(), e.target.end(), edit.references().get(0)));
			case "importScope" -> flag(edit, e, "namespace", "::*", edit.string().equals("members"),
					e.target.end());
			case "recursive" -> flag(edit, e, "recursive", "::**", edit.yes(), after(e, "namespace", e.target.end()));
			case "importAll" -> importAll(edit, e);
			case "filters" -> filters(edit, e);
			case "clients" -> ends(edit, e, "source");
			case "suppliers" -> ends(edit, e, "target");
			default -> about(edit, e);
		};
	}

	private static int after(Element e, String clause, int otherwise) {
		Element.Mark mark = e.mark(clause);
		return mark == null ? otherwise : mark.end();
	}

	private static List<Splice> flag(FieldEdit edit, Element e, String clause, String word, boolean wanted, int at) {
		Element.Mark mark = e.mark(clause);
		if (wanted) return mark != null ? List.of() : List.of(edit.replace(at, at, word));
		return mark == null ? List.of() : List.of(edit.replace(mark.start(), mark.end(), ""));
	}

	private static List<Splice> importAll(FieldEdit edit, Element e) {
		Element.Mark mark = e.mark("importAll");
		if (!edit.yes()) return mark == null ? List.of() : List.of(HeadNaming.cut(edit, mark.start(), mark.end()));
		return mark != null ? List.of() : List.of(edit.replace(e.target.start(), e.target.start(), "all "));
	}

	private static List<Splice> packageKind(FieldEdit edit, Element e) {
		String word = switch (edit.string()) {
			case "standard" -> "standard library";
			case "library" -> "library";
			default -> "";
		};
		int from = Declaration.start(e, "standard", "library");
		if (from >= 0) {
			int to = e.mark("library").end();
			return List.of(word.isEmpty() ? HeadNaming.cut(edit, from, to) : edit.replace(from, to, word));
		}
		if (word.isEmpty()) return List.of();
		int at = e.mark("keyword").start();
		return List.of(edit.replace(at, at, word + " "));
	}

	private static List<Splice> filters(FieldEdit edit, Element e) {
		StringBuilder written = new StringBuilder();
		for (Object condition : (List<?>) edit.value) {
			written.append('[').append(edit.expression((String) condition)).append(']');
		}
		List<Element.Mark> marks = e.marks.stream().filter(m -> m.clause().equals("filter")).toList();
		if (!marks.isEmpty()) {
			return List.of(edit.replace(marks.get(0).start(), marks.get(marks.size() - 1).end(), written.toString()));
		}
		int at = after(e, "recursive", after(e, "namespace", e.target.end()));
		return List.of(edit.replace(at, at, written.toString()));
	}

	private static List<Splice> ends(FieldEdit edit, Element e, String role) {
		List<Ref> refs = e.ends.stream().filter(x -> x.role.equals(role) && x.ref != null).map(x -> x.ref).toList();
		return List.of(edit.replace(refs.get(0).start(), refs.get(refs.size() - 1).end(),
				String.join(", ", edit.references())));
	}

	/** 'about a, b' stands behind the declaration and before the locale and the text. */
	private static List<Splice> about(FieldEdit edit, Element e) {
		String written = String.join(", ", edit.references());
		if (!e.about.isEmpty()) {
			if (written.isEmpty()) {
				Element.Mark mark = e.mark("about");
				return List.of(edit.erase(mark.start(), mark.end()));
			}
			return List.of(edit.replace(e.about.get(0).start(), e.about.get(e.about.size() - 1).end(), written));
		}
		if (written.isEmpty()) return List.of();
		if (e.metaclass.equals("Comment") && e.mark("keyword") == null) {
			int at = e.mark("text").start();
			return List.of(edit.replace(at, at, "comment about " + written + " "));
		}
		int at = -1;
		for (String clause : List.of("keyword", "name", "shortName", "typedBy")) {
			Element.Mark mark = e.mark(clause);
			if (mark != null) at = Math.max(at, mark.end());
		}
		if (at < 0) throw edit.refuse("This element has no place for what it is about");
		return List.of(edit.replace(at, at, " about " + written));
	}
}
