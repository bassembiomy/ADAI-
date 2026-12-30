package com.adia.sysmlv2.edit.fields;

import static com.adia.sysmlv2.edit.fields.BehaviorValues.given;
import static com.adia.sysmlv2.edit.fields.BehaviorValues.names;
import static com.adia.sysmlv2.edit.fields.BehaviorValues.part;
import static com.adia.sysmlv2.edit.fields.BehaviorValues.reference;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.Places;
import com.adia.sysmlv2.edit.Splice;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;

/** The clauses that several fields write: what is accepted or carried, and what 'accept' waits for. */
final class BehaviorClauses {
	private BehaviorClauses() {
	}

	/* ---- a payload: 'name : Type [n]' ---- */

	static String payload(FieldEdit edit, Map<?, ?> value, Element scope) {
		String name = part(edit, value, "name");
		String multiplicity = part(edit, value, "multiplicity");
		Object type = value.get("type");
		if (!given(type)) throw edit.refuse("say what type of thing is received or carried");
		return (name.isEmpty() ? "" : edit.name(name) + " : ") + reference(edit, type, scope)
				+ (multiplicity.isEmpty() ? "" : " " + edit.multiplicity(multiplicity));
	}

	/** Changes a written payload part by part, so that what the value cannot say stays. */
	static List<Splice> payload(FieldEdit edit, Element payload, Map<?, ?> value, Element scope) {
		List<Splice> splices = new ArrayList<>();
		String text = edit.text();
		String name = part(edit, value, "name");
		String multiplicity = part(edit, value, "multiplicity");
		Object wanted = value.get("type");
		Ref type = payload.types.isEmpty() ? null : payload.types.get(0);
		// A name written from the root, '$::', starts at its mark.
		int typeStart = type == null ? -1 : type.global ? text.lastIndexOf('$', type.start()) : type.start();
		if (type == null) {
			if (given(wanted)) throw edit.refuse("the type cannot be added to this declaration; edit it in the text");
		} else if (!given(wanted)) {
			throw edit.refuse("say what type of thing is received or carried");
		} else if (!names(wanted, type, null)) {
			splices.add(edit.replace(typeStart - (type.conjugated ? 1 : 0), type.end(), reference(edit, wanted, scope)));
		}
		String written = payload.declaredName;
		if (written == null && !name.isEmpty() && type != null) {
			int at = typeStart;
			while (at > 0 && text.charAt(at - 1) == ' ') at--;
			boolean typed = at > 0 && text.charAt(at - 1) == ':';
			splices.add(typed ? edit.replace(at - 1, at - 1, edit.name(name) + " ")
					: edit.replace(typeStart, typeStart, edit.name(name) + " : "));
		} else if (written != null && !name.equals(written)) {
			if (!name.isEmpty()) splices.add(edit.replace(payload.nameStart, payload.nameEnd, edit.name(name)));
			else if (type != null) splices.add(edit.replace(payload.nameStart, typeStart, ""));
			else throw edit.refuse("this declaration has nothing but its name");
		}
		Element.Multiplicity current = payload.multiplicity;
		if (multiplicity.isEmpty()) {
			if (current != null) splices.add(edit.erase(current.start, current.end));
		} else if (current == null) {
			splices.add(edit.replace(payload.end, payload.end, " " + edit.multiplicity(multiplicity)));
		} else if (!multiplicity.equals(current.text)) {
			splices.add(edit.replace(current.start, current.end, edit.multiplicity(multiplicity)));
		}
		return splices;
	}

	/* ---- what 'accept' waits for ---- */

	/** The new clause, from 'accept' on. */
	static String accept(FieldEdit edit, Map<?, ?> value, Element scope) {
		String via = part(edit, value, "via");
		return "accept " + waited(edit, value, scope) + (via.isEmpty() ? "" : " via " + edit.expression(via));
	}

	private static String kind(FieldEdit edit, Map<?, ?> value) {
		String on = part(edit, value, "on");
		if (!on.equals("receive") && !on.equals("after") && !on.equals("at") && !on.equals("when")) {
			throw edit.refuse("say what is waited for: something received, after a time, at a time or when a condition is true");
		}
		return on;
	}

	private static String time(FieldEdit edit, Map<?, ?> value) {
		String expression = part(edit, value, "expression");
		if (expression.isEmpty()) throw edit.refuse("say the time or duration: how long, at which time or when");
		return edit.expression(expression);
	}

	private static String waited(FieldEdit edit, Map<?, ?> value, Element scope) {
		String on = kind(edit, value);
		return on.equals("receive") ? payload(edit, value, scope) : on + " " + time(edit, value);
	}

	/** Changes the written 'accept' clause of an accept action or a transition. */
	static List<Splice> accept(FieldEdit edit, Element e, Map<?, ?> value, Element scope) {
		Element.Mark mark = e.mark("accept");
		Element.End end = e.ends.stream().filter(x -> x.role.equals("trigger")).findFirst().orElse(null);
		if (mark == null || end == null) throw edit.refuse("this has no 'accept' clause to change");
		List<Splice> splices = new ArrayList<>();
		String on = kind(edit, value);
		boolean received = end.element != null;
		if (received && on.equals("receive")) {
			splices.addAll(payload(edit, end.element, value, scope));
		} else if (!received && !on.equals("receive")) {
			String expression = time(edit, value);
			if (!on.equals(end.name)) splices.add(edit.replace(end.start, end.start + end.name.length(), on));
			if (!expression.equals(edit.text().substring(end.expr.start, end.expr.end))) {
				splices.add(edit.replace(end.expr.start, end.expr.end, expression));
			}
		} else {
			splices.add(edit.replace(end.start, mark.end(), waited(edit, value, scope)));
		}
		splices.addAll(via(edit, e, mark.end(), part(edit, value, "via")));
		return splices;
	}

	private static List<Splice> via(FieldEdit edit, Element e, int after, String via) {
		Element.Mark mark = e.mark("via");
		if (mark == null) {
			return via.isEmpty() ? List.of() : List.of(edit.replace(after, after, " via " + edit.expression(via)));
		}
		if (via.isEmpty()) return List.of(edit.erase(mark.start(), mark.end()));
		var current = Places.within(e, "via");
		if (current == null || via.equals(edit.text().substring(current.start, current.end))) return List.of();
		return List.of(edit.replace(current.start, current.end, edit.expression(via)));
	}
}
