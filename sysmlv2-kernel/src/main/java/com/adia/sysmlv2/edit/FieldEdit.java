package com.adia.sysmlv2.edit;

import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.resolve.Workspace;

/** One {@code set} as a writer sees it: the element before the change, the field and the value. */
public final class FieldEdit {
	private final EditContext context;
	public final Element element;
	public final String field;
	public final Object value;

	private final Operands operands;

	/** {@code qualification} 0 writes the shortest name of an element given by id, 1 its qualified name. */
	FieldEdit(EditContext context, Element element, String field, Object value, int qualification) {
		this(context, element, field, value, new Operands(context, element.owner, element.file.path, qualification));
	}

	private FieldEdit(EditContext context, Element element, String field, Object value, Operands operands) {
		this.context = context;
		this.element = element;
		this.field = field;
		this.value = value;
		this.operands = operands;
	}

	/** True if every element given by id is referenced from within the written element. */
	boolean resolvedWithin(Element written) {
		return operands.resolvedWithin(written);
	}

	public String text() {
		return element.file.text;
	}

	public Workspace workspace() {
		return context.before.workspace;
	}

	public ApiException refuse(String message) {
		return Edits.invalid(message);
	}

	public Splice replace(int start, int end, String replacement) {
		return new Splice(element.file.path, start, end, replacement);
	}

	/** Removes [start, end) with the spaces before it. */
	public Splice erase(int start, int end) {
		int from = start;
		while (from > 0 && text().charAt(from - 1) == ' ') from--;
		return replace(from, end, "");
	}

	/** An expression, name or reference as notation, refused when it is anything else. */
	public String expression(String typed) {
		return new Fragments(element.file.path).expression(typed);
	}

	public String name(String name) {
		return new Fragments(element.file.path).name(name);
	}

	/**
	 * An element named by id or as notation, written from where the element stands. A reference of the form's shape,
	 * {@code {name, targetId, conjugated}}, is written by its name, or else by its id.
	 */
	public String reference(Object operand) {
		if (operand instanceof Map<?, ?> ref) {
			Object named = ref.get("name") instanceof String n && !n.isBlank() ? n : ref.get("targetId");
			String written = operands.text(named);
			return Boolean.TRUE.equals(ref.get("conjugated")) && !written.startsWith("~") ? "~" + written : written;
		}
		return operands.text(operand);
	}

	/** The value of a references field, each as notation. */
	public List<String> references() {
		return value instanceof List<?> list ? list.stream().map(this::reference).toList() : List.of();
	}

	/** The value of a field that holds text; empty when nothing is stated. */
	public String string() {
		return value == null ? "" : value.toString();
	}

	public boolean yes() {
		return Boolean.TRUE.equals(value);
	}

	/** The bounds in brackets. */
	public String multiplicity(String bounds) {
		return "[" + Fragments.multiplicity(bounds) + "]";
	}

	/** Text as a comment of the notation. */
	public String comment(String words) {
		return Fragments.comment(words);
	}

	/** Text as a string of the notation. */
	public String quoted(String words) {
		return Fragments.string(words);
	}

	/** A new member of an element, at the end of its body or at its start. */
	public Splice addMember(Element owner, String member, boolean first) {
		if (inline(owner)) return replace(owner.bodyStart, owner.bodyEnd, " " + member + " ");
		return Layout.into(owner, member, first).splice();
	}

	/** A body written empty on one line, as '{ }', which stays on that line. */
	private boolean inline(Element owner) {
		if (owner.bodyStart < 0) return false;
		String body = text().substring(owner.bodyStart, owner.bodyEnd);
		return body.isBlank() && body.indexOf('\n') < 0;
	}

	/** Takes a member away; a body that held nothing else is closed with ';' again. */
	public Splice removeMember(Element member) {
		return Layout.dropped(member);
	}

	/** The splice of an expression field at {@link Places}, or null when the notation has no place for it. */
	public Splice place(String written) {
		String expression = expression(written);
		if (field.equals("expression") && element.expression == null && Places.holder(element) == null
				&& inline(element) && !element.metaclass.contains("Requirement")) {
			return replace(element.bodyStart, element.bodyEnd, " " + expression + " ");
		}
		return Places.splice(element, field, expression);
	}

	/** The same set seen from another element, such as an action written inside the one that is changed. */
	public FieldEdit of(Element other, String otherField, Object otherValue) {
		return new FieldEdit(context, other, otherField, otherValue, operands.at(other.owner));
	}

	/** Like {@link #reference(Object)}, for an operand written somewhere else than next to the element. */
	public String reference(Object operand, Element scope) {
		return operands.at(scope).text(operand);
	}

	/** Where the head of the element ends: at its body or its ';'. */
	public int headEnd() {
		return Places.headEnd(element);
	}

	/** A new member, written without outer indentation, at the start or the end of the body of an element. */
	public Splice member(Element owner, String member, boolean first) {
		return Layout.into(owner, member, first).splice();
	}

	/** Removes a member; a body that holds nothing else becomes ';' again. */
	public Splice remove(Element member) {
		Element owner = member.owner;
		String text = text();
		if (owner.bodyStart >= 0 && text.substring(owner.bodyStart, member.start).isBlank()
				&& text.substring(member.end, owner.bodyEnd).isBlank()) {
			int from = owner.bodyStart - 1;
			while (from > 0 && Character.isWhitespace(text.charAt(from - 1))) from--;
			return replace(from, owner.end, ";");
		}
		Splice line = Layout.removal(member);
		// Behind other text on its line, the spaces before it go with it.
		return line.text().isEmpty() && line.start() == member.start && line.end() == member.end ? erase(member.start, member.end)
				: line;
	}
}
