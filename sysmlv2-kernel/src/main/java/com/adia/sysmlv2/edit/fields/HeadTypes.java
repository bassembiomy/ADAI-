package com.adia.sysmlv2.edit.fields;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Places;
import com.adia.sysmlv2.edit.Splice;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;

/** Writes types, specialization, multiplicity and value. */
final class HeadTypes implements FieldWriter {
	@Override
	public Set<String> fields() {
		return Set.of("typedBy", "specializes", "redefines", "references", "crosses", "crossMultiplicity",
				"multiplicity", "ordered", "nonunique", "value", "valueKind");
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		Element e = edit.element;
		return switch (edit.field) {
			case "typedBy" -> clause(edit, e, ":", e.types);
			case "specializes" -> clause(edit, e, ":>", e.specializes);
			case "redefines" -> clause(edit, e, ":>>", e.redefines);
			case "references" -> clause(edit, e, "::>", e.references);
			case "crosses" -> clause(edit, e, "=>", e.crosses);
			case "crossMultiplicity" -> crossing(edit, e);
			case "multiplicity" -> multiplicity(edit, e);
			case "ordered", "nonunique" -> flag(edit, e);
			case "value" -> value(edit, e);
			default -> valueKind(edit, e);
		};
	}

	private static List<Element.Mark> marks(Element e, String clause) {
		return e.marks.stream().filter(m -> m.clause().equals(clause)).toList();
	}

	/** Adds a clause behind the declaration, or in front of {@code before} when that is not -1. */
	private static List<Splice> add(FieldEdit edit, Element e, String clause, int before) {
		Splice longer = Declaration.lengthened(edit, e, clause);
		if (longer != null) return List.of(longer);
		if (before >= 0) return List.of(edit.replace(before, before, clause + " "));
		int at = Declaration.end(e);
		if (at >= 0) return List.of(edit.replace(at, at, " " + clause));
		at = Declaration.start(e, "value", "body", "text");
		if (at < 0) throw edit.refuse("This element has no place for that clause");
		return List.of(edit.replace(at, at, clause + " "));
	}

	private static List<Splice> clause(FieldEdit edit, Element e, String word, List<Ref> current) {
		String written = String.join(", ", edit.references());
		List<Element.Mark> marks = marks(e, edit.field);
		if (current.isEmpty()) {
			if (written.isEmpty()) return List.of();
			// The definition reads best before what is subset or redefined.
			int before = edit.field.equals("typedBy") ? Declaration.start(e, "specializes", "redefines", "crosses") : -1;
			return add(edit, e, word + " " + written, before);
		}
		if (written.isEmpty()) {
			if (marks.isEmpty() || marks.get(0).start() == current.get(0).start() && !e.metaclass.startsWith("Metadata")) {
				throw edit.refuse("The element is written by what it refers to; delete the element instead");
			}
			return marks.stream().map(m -> edit.erase(m.start(), m.end())).toList();
		}
		List<Splice> splices = new ArrayList<>();
		if (marks.isEmpty()) {
			if (e.declaredName == null && "variant".equals(e.role) && written.contains("::")) written = "::> " + written;
			splices.add(span(edit, current.get(0).start(), current.get(current.size() - 1).end(), written));
			return splices;
		}
		Element.Mark first = marks.get(0);
		List<Ref> here = current.stream().filter(r -> r.start() >= first.start() && r.end() <= first.end()).toList();
		splices.add(span(edit, here.get(0).start(), here.get(here.size() - 1).end(), written));
		marks.stream().skip(1).forEach(m -> splices.add(edit.erase(m.start(), m.end())));
		return splices;
	}

	/** Replaces the written references, a '~' before the first included. */
	private static Splice span(FieldEdit edit, int start, int end, String written) {
		int from = start > 0 && edit.text().charAt(start - 1) == '~' ? start - 1 : start;
		return edit.replace(from, end, written);
	}

	private static List<Splice> multiplicity(FieldEdit edit, Element e) {
		String value = edit.string();
		Element.Multiplicity current = e.multiplicity;
		if (value.isEmpty()) return current == null ? List.of() : List.of(edit.erase(current.start, current.end));
		String written = edit.multiplicity(value);
		if (current != null) return List.of(edit.replace(current.start, current.end, written));
		Splice longer = Declaration.lengthened(edit, e, written);
		if (longer != null) return List.of(longer);
		int at = e.nameEnd >= 0 ? e.nameEnd : Declaration.end(e);
		if (at < 0) throw edit.refuse("This element has no place for a multiplicity");
		return List.of(edit.replace(at, at, written));
	}

	private static List<Splice> flag(FieldEdit edit, Element e) {
		List<Element.Mark> marks = marks(e, edit.field);
		if (!edit.yes()) return marks.stream().map(m -> edit.erase(m.start(), m.end())).toList();
		if (!marks.isEmpty()) return List.of();
		return add(edit, e, edit.field, edit.field.equals("ordered") ? Declaration.start(e, "nonunique") : -1);
	}

	/** 'end [0..*] part a': the number of links stands before the keyword of the end. */
	private static List<Splice> crossing(FieldEdit edit, Element e) {
		String value = edit.string();
		Element crossing = e.children.stream().filter(c -> "crossing".equals(c.role)).findFirst().orElse(null);
		Element.Multiplicity current = crossing == null ? null : crossing.multiplicity;
		if (current != null) {
			if (!value.isEmpty()) {
				return List.of(edit.replace(current.start, current.end, edit.multiplicity(value)));
			}
			if (crossing.declaredName == null && crossing.types.isEmpty()) {
				return List.of(HeadNaming.cut(edit, current.start, current.end));
			}
			return List.of(edit.erase(current.start, current.end));
		}
		if (value.isEmpty()) return List.of();
		Element.Mark end = e.mark("end");
		if (end == null || e.mark("keyword") == null) {
			throw edit.refuse("Write the kind of the end first, such as 'end part', to give it a number of links");
		}
		return List.of(edit.replace(end.end(), end.end(), " " + edit.multiplicity(value)));
	}

	private static List<Splice> value(FieldEdit edit, Element e) {
		String value = edit.string();
		if (value.isEmpty()) {
			return e.value == null ? List.of() : List.of(edit.erase(e.value.start, e.value.end));
		}
		// The short forms of allocations and flows take no value.
		if (e.value == null && (e.metaclass.equals("AllocationUsage") || e.metaclass.endsWith("FlowUsage"))) {
			Splice longer = Declaration.lengthened(edit, e, "= " + edit.expression(value));
			if (longer != null) return List.of(longer);
		}
		Splice splice = Places.of(e, "value") == null ? null : edit.place(value);
		if (splice == null) throw edit.refuse("This element cannot take a value");
		return List.of(splice);
	}

	/** Replaces '=', ':=', 'default', ... before the expression, keeping the space behind it. */
	private static List<Splice> valueKind(FieldEdit edit, Element e) {
		if (e.value == null || edit.string().isEmpty()) return List.of();
		String text = edit.text();
		int end = e.value.expr.start;
		while (end > e.value.start && Character.isWhitespace(text.charAt(end - 1))) end--;
		String written = edit.string();
		if (end == e.value.expr.start) written += " ";
		if (Character.isLetter(written.charAt(0)) && !Character.isWhitespace(text.charAt(e.value.start - 1))) {
			written = " " + written;
		}
		return List.of(edit.replace(e.value.start, end, written));
	}
}
