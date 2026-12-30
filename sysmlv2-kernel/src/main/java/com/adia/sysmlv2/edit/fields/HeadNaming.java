package com.adia.sysmlv2.edit.fields;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Layout;
import com.adia.sysmlv2.edit.Splice;
import com.adia.sysmlv2.model.Element;

/** Writes names, documentation and other notes; renaming a written name is done by {@code set} itself. */
final class HeadNaming implements FieldWriter {
	@Override
	public Set<String> fields() {
		return Set.of("name", "shortName", "doc", "body", "locale", "language", "keywords");
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		Element e = edit.element;
		return switch (edit.field) {
			case "name" -> name(edit, e);
			case "shortName" -> shortName(edit, e);
			case "doc" -> doc(edit, e);
			case "body" -> List.of(comment(edit, e, edit.string()));
			case "locale" -> locale(edit, e);
			case "language" -> clause(edit, e, "language", "language " + edit.quoted(edit.string()));
			default -> keywords(edit, e);
		};
	}

	/** Removes [start, end) and one space beside it. */
	static Splice cut(FieldEdit edit, int start, int end) {
		if (end < edit.text().length() && edit.text().charAt(end) == ' ') return edit.replace(start, end + 1, "");
		return edit.erase(start, end);
	}

	private static List<Splice> name(FieldEdit edit, Element e) {
		String value = edit.string();
		if (value.isEmpty()) {
			if (e.nameStart < 0) return List.of();
			return List.of(unnamed(edit, e, e.nameStart, e.nameEnd, e.shortNameStart >= 0));
		}
		return List.of(Declaration.identification(edit, e, edit.name(value)));
	}

	private static List<Splice> shortName(FieldEdit edit, Element e) {
		String value = edit.string();
		Element.Mark written = e.mark("shortName");
		if (value.isEmpty()) {
			return written == null ? List.of()
					: List.of(unnamed(edit, e, written.start(), written.end(), e.nameStart >= 0));
		}
		String part = "<" + edit.name(value) + ">";
		if (e.nameStart >= 0) return List.of(edit.replace(e.nameStart, e.nameStart, part + " "));
		return List.of(Declaration.identification(edit, e, part));
	}

	/** Removes a name; 'metadata x : T' without any name left is written 'metadata T'. */
	private static Splice unnamed(FieldEdit edit, Element e, int start, int end, boolean another) {
		Element.Mark type = e.metaclass.equals("MetadataUsage") ? e.mark("typedBy") : null;
		if (another || type == null || edit.text().charAt(type.start()) != ':') return cut(edit, start, end);
		int behind = type.start() + 1;
		while (edit.text().charAt(behind) == ' ') behind++;
		return edit.replace(start, behind, "");
	}

	private static List<Splice> doc(FieldEdit edit, Element e) {
		String value = edit.string();
		Element doc = e.children.stream().filter(c -> c.metaclass.equals("Documentation")).findFirst().orElse(null);
		if (doc == null) {
			return value.isEmpty() ? List.of() : List.of(edit.addMember(e, "doc " + edit.comment(value), true));
		}
		if (!value.isEmpty()) return List.of(comment(edit, doc, value));
		if (doc.declaredName != null || doc.declaredShortName != null || doc.language != null) {
			throw edit.refuse("The documentation has a name or locale of its own, which would be lost; delete it instead");
		}
		return List.of(edit.removeMember(doc));
	}

	/** The comment of a note, with the indentation of the note. */
	private static Splice comment(FieldEdit edit, Element note, String words) {
		Element.Mark text = note.mark("text");
		String indent = Layout.indentAt(edit.text(), note.start);
		return edit.replace(text.start(), text.end(), edit.comment(words).replace("\n", "\n" + indent));
	}

	private static List<Splice> locale(FieldEdit edit, Element e) {
		String value = edit.string();
		Element.Mark written = e.mark("locale");
		if (value.isEmpty()) return written == null ? List.of() : List.of(cut(edit, written.start(), written.end()));
		if (written != null) return clause(edit, e, "locale", "locale " + edit.quoted(value));
		int at = e.mark("text").start();
		return List.of(edit.replace(at, at, "locale " + edit.quoted(value) + " "));
	}

	private static List<Splice> clause(FieldEdit edit, Element e, String clause, String written) {
		Element.Mark mark = e.mark(clause);
		return List.of(edit.replace(mark.start(), mark.end(), written));
	}

	private static List<Splice> keywords(FieldEdit edit, Element e) {
		List<String> words = edit.references().stream().map(name -> "#" + name).toList();
		List<Element.Mark> written = e.marks.stream().filter(m -> m.clause().equals("keywords")).toList();
		if (written.isEmpty()) {
			if (words.isEmpty()) return List.of();
			int at = HeadModifiers.position(e, "keywords");
			return List.of(edit.replace(at, at, String.join(" ", words) + " "));
		}
		if (words.isEmpty()) {
			List<Splice> splices = new ArrayList<>();
			written.forEach(m -> splices.add(cut(edit, m.start(), m.end())));
			return splices;
		}
		return List.of(edit.replace(written.get(0).start(), written.get(written.size() - 1).end(),
				String.join(" ", words)));
	}
}
