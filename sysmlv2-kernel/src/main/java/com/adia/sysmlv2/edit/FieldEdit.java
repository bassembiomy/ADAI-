package com.adia.sysmlv2.edit;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.resolve.Workspace;

/** One {@code set} as a writer sees it: the element before the change, the field and the value. */
public final class FieldEdit {
	private final EditContext context;
	public final Element element;
	public final String field;
	public final Object value;

	FieldEdit(EditContext context, Element element, String field, Object value) {
		this.context = context;
		this.element = element;
		this.field = field;
		this.value = value;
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

	/** An element named by id or as notation, written from where the element stands. */
	public String reference(Object operand) {
		return new Operands(context, element.owner, element.file.path, 0).text(operand);
	}

	/** The splice of an expression field at {@link Places}, or null when the notation has no place for it. */
	public Splice place(String written) {
		return Places.splice(element, field, expression(written));
	}
}
