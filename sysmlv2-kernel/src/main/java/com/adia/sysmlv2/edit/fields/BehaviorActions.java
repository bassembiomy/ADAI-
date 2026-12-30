package com.adia.sysmlv2.edit.fields;

import static com.adia.sysmlv2.edit.fields.BehaviorValues.given;
import static com.adia.sysmlv2.edit.fields.BehaviorValues.hasContent;
import static com.adia.sysmlv2.edit.fields.BehaviorValues.names;
import static com.adia.sysmlv2.edit.fields.BehaviorValues.part;
import static com.adia.sysmlv2.edit.fields.BehaviorValues.reference;
import static com.adia.sysmlv2.edit.fields.BehaviorValues.text;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Places;
import com.adia.sysmlv2.edit.Splice;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;

/**
 * Writes what an action does: the effect of a transition, what a state does on entry, while in it and on exit, and the
 * details of send, assign and terminate.
 */
final class BehaviorActions implements FieldWriter {
	/** Kinds written as a clause after an optional 'action name'. */
	private static final Set<String> NODES = Set.of("send", "assign", "accept");

	@Override
	public Set<String> fields() {
		return Set.of("effect", "entry", "do", "exit", "step", "sends", "via", "to", "assigned", "newValue", "terminates");
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		return switch (edit.field) {
			case "effect" -> effect(edit);
			case "entry", "do", "exit" -> subaction(edit);
			case "step" -> step(edit);
			default -> detail(edit);
		};
	}

	/* ---- send, assign, terminate ---- */

	private static List<Splice> detail(FieldEdit edit) {
		Element e = edit.element;
		String metaclass = switch (edit.field) {
			case "sends", "via", "to" -> "SendActionUsage";
			case "assigned", "newValue" -> "AssignmentActionUsage";
			default -> "TerminateActionUsage";
		};
		if (!e.metaclass.equals(metaclass)) throw edit.refuse("this element has no '" + edit.field + "'");
		String value = text(edit, edit.value);
		if (!value.isEmpty()) {
			Splice splice = edit.place(value);
			if (splice == null) throw edit.refuse("there is no place for '" + edit.field + "' here");
			return List.of(splice);
		}
		switch (edit.field) {
			case "sends": {
				Element.End item = item(e, "item");
				return item == null ? List.of() : List.of(edit.erase(item.expr.start, item.expr.end));
			}
			case "via", "to", "terminates": {
				Element.Mark mark = e.mark(edit.field);
				return mark == null ? List.of() : List.of(edit.erase(mark.start(), mark.end()));
			}
			default:
				throw edit.refuse("an assignment needs what it changes and the value it gets");
		}
	}

	private static Element.End item(Element e, String role) {
		return e.ends.stream().filter(x -> x.role.equals(role) && x.expr != null).findFirst().orElse(null);
	}

	/* ---- effect of a transition ---- */

	private static List<Splice> effect(FieldEdit edit) {
		Element e = edit.element;
		if (!e.metaclass.equals("TransitionUsage")) throw edit.refuse("only a transition has an effect");
		Map<?, ?> value = BehaviorValues.object(edit, edit.value);
		Element.End end = e.ends.stream().filter(x -> x.role.equals("effect")).findFirst().orElse(null);
		if (end != null) {
			if (value == null) {
				if (hasContent(end.element)) throw edit.refuse("the effect has steps inside; delete them first");
				Element.Mark mark = e.mark("effect");
				return List.of(edit.erase(mark.start(), mark.end()));
			}
			return change(edit, end.element, value, end.start, end.end, e.owner);
		}
		if (value == null) return List.of();
		if (e.mark("else") != null) throw edit.refuse("the otherwise branch does nothing on the way");
		String words = "do " + clause(edit, value, e.owner, false);
		Element.Mark then = e.mark("then");
		if (then == null) throw edit.refuse("there is no place for an effect here");
		Splice splice = BehaviorValues.clause(edit, then.start(), words);
		Element.Mark keyword = e.mark("keyword");
		if (keyword != null) {
			if (!edit.text().substring(keyword.start(), keyword.end()).equals("succession")) return List.of(splice);
			return List.of(edit.replace(keyword.start(), keyword.end(), "transition"), splice);
		}
		Element.Mark first = e.mark("first");
		return first == null ? List.of(splice)
				: List.of(edit.replace(first.start(), first.start(), "transition "), splice);
	}

	/* ---- entry, do, exit ---- */

	private static List<Splice> subaction(FieldEdit edit) {
		Element state = edit.element;
		if (!BehaviorValues.isState(state)) throw edit.refuse("only a state has entry, do and exit actions");
		Map<?, ?> value = BehaviorValues.object(edit, edit.value);
		Element current = state.children.stream().filter(c -> edit.field.equals(c.role)).findFirst().orElse(null);
		if (current == null) {
			if (value == null) return List.of();
			String words = clause(edit, value, state, true);
			String member = edit.field + (words.isEmpty() ? "" : " " + words) + ";";
			return List.of(edit.addMember(state, member, edit.field.equals("entry")));
		}
		if (value == null) {
			if (hasContent(current)) throw edit.refuse("this action has steps inside; delete them first");
			if (edit.field.equals("entry") && state.children.stream().anyMatch(c -> c.ends.stream()
					.anyMatch(x -> x.role.equals("source") && x.element == current))) {
				throw edit.refuse("the state machine starts after 'entry'; clear 'Starts in' first");
			}
			return List.of(edit.removeMember(current));
		}
		return inState(edit, current, value, state);
	}

	/** The action itself, when it is the entry, do, exit or effect action. */
	private static List<Splice> step(FieldEdit edit) {
		Element e = edit.element;
		Map<?, ?> value = BehaviorValues.object(edit, edit.value);
		if (value == null) throw edit.refuse("remove this step where it belongs, on the state or the transition");
		if ("effect".equals(e.role)) {
			Element.End end = e.owner.ends.stream().filter(x -> x.element == e).findFirst().orElse(null);
			if (end == null) throw edit.refuse("this is not the effect of a transition");
			return change(edit, e, value, end.start, end.end, e.owner.owner);
		}
		if (e.role == null || e.mark("role") == null) throw edit.refuse("this element is not a step of a state");
		return inState(edit, e, value, e.owner);
	}

	/** Changes the action written after 'entry', 'do' or 'exit'. */
	private static List<Splice> inState(FieldEdit edit, Element action, Map<?, ?> value, Element scope) {
		Element.Mark role = action.mark("role");
		String text = edit.text();
		int to = action.bodyStart >= 0 ? action.bodyStart - 1 : action.end;
		if (action.bodyStart < 0 && to > 0 && text.charAt(to - 1) == ';') to--;
		while (to > role.end() && Character.isWhitespace(text.charAt(to - 1))) to--;
		int from = BehaviorValues.skip(text, role.end());
		return change(edit, action, value, Math.min(from, to), to, scope);
	}

	/* ---- one action value ---- */

	private static String kind(FieldEdit edit, Map<?, ?> value) {
		String kind = part(edit, value, "do");
		if (!NODES.contains(kind) && !kind.equals("nothing") && !kind.equals("perform") && !kind.equals("action")) {
			throw edit.refuse("say what is done: nothing, perform, send, assign, accept or action");
		}
		return kind;
	}

	private static String current(Element a) {
		return switch (a.metaclass) {
			case "SendActionUsage" -> "send";
			case "AssignmentActionUsage" -> "assign";
			case "AcceptActionUsage" -> "accept";
			default -> {
				if (a.metaclass.equals("PerformActionUsage") && !a.references.isEmpty()) yield "perform";
				yield a.declaredName == null && a.types.isEmpty() && a.children.isEmpty() && a.mark("keyword") == null
						? "nothing" : "action";
			}
		};
	}

	/** A whole new action; {@code ends} says that a ';' follows it. */
	private static String clause(FieldEdit edit, Map<?, ?> value, Element scope, boolean ends) {
		switch (kind(edit, value)) {
			case "nothing":
				if (ends) return "";
				throw edit.refuse("a transition without an effect has no 'do'; remove the effect instead");
			case "perform": {
				Object action = value.get("action");
				if (!given(action)) throw edit.refuse("choose the action that is performed");
				return reference(edit, action, scope);
			}
			case "send": {
				String sends = part(edit, value, "sends");
				String via = part(edit, value, "via");
				String to = part(edit, value, "to");
				if (!ends && sends.isEmpty() && via.isEmpty() && to.isEmpty()) throw edit.refuse("say what is sent");
				return "send" + (sends.isEmpty() ? "" : " " + edit.expression(sends))
						+ (via.isEmpty() ? "" : " via " + edit.expression(via))
						+ (to.isEmpty() ? "" : " to " + edit.expression(to));
			}
			case "assign": {
				String target = part(edit, value, "target");
				String newValue = part(edit, value, "value");
				if (target.isEmpty() || newValue.isEmpty()) {
					throw edit.refuse("an assignment needs what it changes and the value it gets");
				}
				return "assign " + edit.expression(target) + " := " + edit.expression(newValue);
			}
			case "accept":
				return BehaviorClauses.accept(edit, value, scope);
			default: {
				String name = part(edit, value, "name");
				Object type = value.get("type");
				return "action" + (name.isEmpty() ? "" : " " + edit.name(name))
						+ (given(type) ? " : " + reference(edit, type, scope) : "");
			}
		}
	}

	/** Changes the action written in text[from, to). */
	private static List<Splice> change(FieldEdit edit, Element action, Map<?, ?> value, int from, int to, Element scope) {
		String kind = kind(edit, value);
		String current = current(action);
		if (kind.equals(current)) {
			return switch (kind) {
				case "nothing" -> List.of();
				case "perform" -> perform(edit, action, value, scope);
				case "send" -> send(edit, action, value);
				case "assign" -> assign(edit, action, value);
				case "accept" -> BehaviorClauses.accept(edit, action, value, scope);
				default -> declared(edit, action, value, from, to, scope);
			};
		}
		if (hasContent(action)) throw edit.refuse("this action has steps inside, which another kind of doing would lose");
		boolean ends = to < edit.text().length() && action.role != null && !"effect".equals(action.role);
		String words = clause(edit, value, scope, ends);
		// Behind 'action name', one clause is exchanged for another and the declaration stays.
		Element.Mark node = action.mark(current.equals("send") ? "send" : current.equals("assign") ? "assigned" : "accept");
		if (NODES.contains(kind) && NODES.contains(current) && node != null) from = node.start();
		int end = to;
		if (action.bodyStart >= 0 && to >= action.end) end = action.bodyStart - 1;
		boolean keepsBody = !kind.equals("nothing") && !kind.equals("perform");
		if (!keepsBody && action.bodyStart >= 0) end = action.bodyEnd + 1;
		List<Splice> splices = new ArrayList<>();
		String text = edit.text();
		boolean closed = end < text.length() && (text.charAt(end) == ';' || text.charAt(end) == '{')
				|| "effect".equals(action.role) || end > 0 && text.charAt(end - 1) == '}';
		if (words.isEmpty()) {
			boolean semicolon = end < text.length() && text.charAt(end) == ';';
			int start = from;
			while (start > 0 && text.charAt(start - 1) == ' ') start--;
			splices.add(edit.replace(start, end, semicolon ? "" : ";"));
		} else {
			String lead = from > 0 && Character.isWhitespace(text.charAt(from - 1)) ? "" : " ";
			splices.add(edit.replace(from, end, lead + words + (closed ? "" : ";")));
		}
		return splices;
	}

	private static List<Splice> perform(FieldEdit edit, Element action, Map<?, ?> value, Element scope) {
		Object wanted = value.get("action");
		Ref current = action.references.get(0);
		if (!given(wanted)) throw edit.refuse("choose the action that is performed");
		if (names(wanted, current, null)) return List.of();
		return List.of(edit.replace(current.start(), current.end(), reference(edit, wanted, scope)));
	}

	private static List<Splice> send(FieldEdit edit, Element action, Map<?, ?> value) {
		List<Splice> splices = new ArrayList<>();
		for (String key : List.of("sends", "via", "to")) {
			String wanted = part(edit, value, key);
			String written = key.equals("sends") ? written(edit, item(action, "item"))
					: written(edit, action, key);
			if (!wanted.equals(written)) splices.addAll(detail(edit.of(action, key, wanted)));
		}
		return splices;
	}

	private static List<Splice> assign(FieldEdit edit, Element action, Map<?, ?> value) {
		List<Splice> splices = new ArrayList<>();
		String target = part(edit, value, "target");
		String newValue = part(edit, value, "value");
		if (!target.equals(written(edit, item(action, "target")))) {
			splices.addAll(detail(edit.of(action, "assigned", target)));
		}
		if (!newValue.equals(written(edit, action, "newValue"))) {
			splices.addAll(detail(edit.of(action, "newValue", newValue)));
		}
		return splices;
	}

	private static String written(FieldEdit edit, Element.End end) {
		return end == null ? "" : edit.text().substring(end.expr.start, end.expr.end);
	}

	private static String written(FieldEdit edit, Element e, String clause) {
		var x = Places.within(e, clause);
		return x == null ? "" : edit.text().substring(x.start, x.end);
	}

	/** 'action name : Type'. */
	private static List<Splice> declared(FieldEdit edit, Element action, Map<?, ?> value, int from, int to,
			Element scope) {
		String name = part(edit, value, "name");
		Object type = value.get("type");
		Ref current = action.types.isEmpty() ? null : action.types.get(0);
		boolean sameShape = !name.isEmpty() == (action.declaredName != null) && given(type) == (current != null);
		if (!sameShape) {
			if (action.mark("keyword") == null) throw edit.refuse("edit this action's declaration in the text");
			int start = action.mark("keyword").start();
			int end = current != null ? current.end() : action.nameEnd >= 0 ? action.nameEnd : action.mark("keyword").end();
			return List.of(edit.replace(start, end, clause(edit, value, scope, true)));
		}
		List<Splice> splices = new ArrayList<>();
		if (!name.isEmpty() && !name.equals(action.declaredName)) {
			splices.add(edit.replace(action.nameStart, action.nameEnd, edit.name(name)));
		}
		if (current != null && !names(type, current, null)) {
			splices.add(edit.replace(current.start(), current.end(), reference(edit, type, scope)));
		}
		return splices;
	}
}
