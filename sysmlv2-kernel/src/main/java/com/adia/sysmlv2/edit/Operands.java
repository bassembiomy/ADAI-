package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.Refs;

/**
 * Operands that name elements, given as an element id or as notation text. Ids are written as the
 * shortest name that resolves and are checked against the parsed result.
 */
final class Operands {
	private static final Pattern ID = Pattern
			.compile("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");

	private final EditContext context;
	private final Element scope;
	private final String file;
	private final int qualification;
	/** Elements given by id, which the written text must resolve to. */
	private final List<Element> intended;

	Operands(EditContext context, Element scope, String file, int qualification) {
		this(context, scope, file, qualification, new ArrayList<>());
	}

	private Operands(EditContext context, Element scope, String file, int qualification, List<Element> intended) {
		this.context = context;
		this.scope = scope;
		this.file = file;
		this.qualification = qualification;
		this.intended = intended;
	}

	/** Operands of the same change that are written somewhere else; they are checked together. */
	Operands at(Element elsewhere) {
		return new Operands(context, elsewhere, file, qualification, intended);
	}

	String text(Object operand) {
		if (!(operand instanceof String s) || s.isBlank()) throw Edits.invalid("an element reference is missing");
		if (!ID.matcher(s).matches()) return new Fragments(file).reference(s);
		Element target = context.before.element(s);
		if (target == null) target = context.libraryById.get(s);
		if (target == null) throw Edits.refused("UNKNOWN_ELEMENT", "no element with id " + s);
		intended.add(target);
		return Targets.write(context.before.workspace.resolver, target, scope, file, qualification);
	}

	/** A single operand or a list of them, comma separated. */
	String list(Object operands) {
		if (!(operands instanceof List<?> list)) return text(operands);
		if (list.isEmpty()) throw Edits.invalid("the list of references is empty");
		return String.join(", ", list.stream().map(this::text).toList());
	}

	/** True if every element given by id is referenced from within the written subtree. */
	boolean resolvedWithin(Element written) {
		Set<String> found = new HashSet<>();
		Set<Element> library = new HashSet<>();
		Refs.forEach(written, (e, ref) -> {
			for (Ref.Segment segment : ref.segments) {
				if (segment.target == null) continue;
				if (segment.target.isLibrary) library.add(segment.target);
				else found.add(segment.target.id);
			}
		});
		Elements.walk(written, true, e -> {
			for (Element.End end : e.ends) {
				if (end.element != null && end.element.id != null) found.add(end.element.id);
			}
		});
		return intended.stream().allMatch(t -> t.isLibrary ? library.contains(t) : found.contains(t.id));
	}
}
