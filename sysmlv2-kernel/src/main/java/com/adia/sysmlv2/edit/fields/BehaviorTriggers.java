package com.adia.sysmlv2.edit.fields;

import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Splice;
import com.adia.sysmlv2.model.Element;

/** Writes what a transition or an accept action waits for. */
final class BehaviorTriggers implements FieldWriter {
	@Override
	public Set<String> fields() {
		return Set.of("trigger");
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		Element e = edit.element;
		boolean transition = e.metaclass.equals("TransitionUsage");
		if (!transition && !e.metaclass.equals("AcceptActionUsage")) {
			throw edit.refuse("only a transition or an accept action waits for something");
		}
		Map<?, ?> value = BehaviorValues.object(edit, edit.value);
		Element.Mark accept = e.mark("accept");
		if (value == null) {
			if (!transition) throw edit.refuse("an accept action has to say what it receives or waits for");
			return accept == null ? List.of() : remove(edit, accept);
		}
		if (accept != null) return BehaviorClauses.accept(edit, e, value, e.owner);
		return add(edit, BehaviorClauses.accept(edit, value, e.owner));
	}

	private static List<Splice> remove(FieldEdit edit, Element.Mark accept) {
		Element e = edit.element;
		Element.Mark via = e.mark("via");
		Splice clause = edit.erase(accept.start(), via == null ? accept.end() : via.end());
		Element.End source = e.ends.stream().filter(x -> x.role.equals("source")).findFirst().orElse(null);
		if (source == null || source.start >= 0) return List.of(clause);
		// Without 'accept' the short form would be a succession: it is written out as a transition.
		String name = source.ref != null ? source.ref.text : source.element.name;
		if (name == null) throw edit.refuse("the state before this has no name to start the transition from");
		String written = source.ref != null ? name : edit.name(name);
		return List.of(edit.replace(accept.start(), accept.start(), "transition first " + written + " "),
				edit.replace(accept.start(), BehaviorValues.skip(edit.text(), via == null ? accept.end() : via.end()), ""));
	}

	/** 'accept' goes before the condition, the effect and the target. */
	private static List<Splice> add(FieldEdit edit, String words) {
		Element e = edit.element;
		if (e.mark("else") != null) throw edit.refuse("the otherwise branch waits for nothing");
		Element.Mark next = e.mark("guard") != null ? e.mark("guard")
				: e.mark("effect") != null ? e.mark("effect") : e.mark("then");
		if (next == null) throw edit.refuse("there is no place for 'accept' here");
		Element.Mark keyword = e.mark("keyword");
		if (keyword != null) {
			Splice clause = BehaviorValues.clause(edit, next.start(), words);
			// A guarded succession that starts to wait for something is a transition.
			if (edit.text().substring(keyword.start(), keyword.end()).equals("succession")) {
				return List.of(edit.replace(keyword.start(), keyword.end(), "transition"), clause);
			}
			return List.of(clause);
		}
		Element.Mark first = e.mark("first");
		if (first != null) {
			return List.of(edit.replace(first.start(), first.start(), "transition "),
					BehaviorValues.clause(edit, next.start(), words));
		}
		Element.End source = e.ends.stream().filter(x -> x.role.equals("source")).findFirst().orElse(null);
		String name = source == null ? null : source.ref != null ? source.ref.text : source.element.name;
		if (name == null) throw edit.refuse("the state before this has no name to start the transition from");
		String written = source.ref != null ? name : edit.name(name);
		return List.of(BehaviorValues.clause(edit, next.start(), "transition first " + written + " " + words));
	}
}
