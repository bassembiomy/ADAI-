package com.adia.sysmlv2.edit.fields;

import static com.adia.sysmlv2.edit.fields.BehaviorValues.given;
import static com.adia.sysmlv2.edit.fields.BehaviorValues.names;
import static com.adia.sysmlv2.edit.fields.BehaviorValues.part;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Splice;
import com.adia.sysmlv2.model.Element;

/** Writes what a connector, succession or transition runs between, and what a flow carries. */
final class ConnectorEnds implements FieldWriter {
	@Override
	public Set<String> fields() {
		return Set.of("ends", "payload");
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		return edit.field.equals("ends") ? ends(edit) : payload(edit);
	}

	private static boolean isFlow(Element e) {
		return e.metaclass.endsWith("Flow") || e.metaclass.endsWith("FlowUsage");
	}

	private static boolean isBinding(Element e) {
		return e.metaclass.startsWith("BindingConnector");
	}

	private static boolean isSuccession(Element e) {
		return e.metaclass.startsWith("Succession") && !isFlow(e) || e.metaclass.equals("TransitionUsage");
	}

	private static boolean isConnector(Element e) {
		return isFlow(e) || isBinding(e) || isSuccession(e) || switch (e.metaclass) {
			case "ConnectionUsage", "InterfaceUsage", "AllocationUsage", "Connector" -> true;
			default -> false;
		};
	}

	/* ---- ends ---- */

	private static List<Splice> ends(FieldEdit edit) {
		Element e = edit.element;
		if (!isConnector(e)) throw edit.refuse("only connections, flows, successions and transitions have ends");
		List<Map<?, ?>> wanted = new ArrayList<>();
		for (Object item : BehaviorValues.list(edit, edit.value)) {
			Map<?, ?> end = BehaviorValues.object(edit, item);
			if (end == null) throw edit.refuse("every end needs the thing it is at");
			wanted.add(end);
		}
		List<Element.End> current = e.ends.stream()
				.filter(x -> x.role.equals("source") || x.role.equals("target") || x.role.equals("end")).toList();
		for (int i = 0; i < wanted.size(); i++) {
			// An end at a step that has no name is sent back without one; it stays as it is.
			boolean unnamed = i < current.size() && current.get(i).element != null && current.get(i).element.name == null;
			if (!unnamed && !given(wanted.get(i).get("feature"))) {
				throw edit.refuse("every end needs the thing it is at");
			}
		}
		if (wanted.isEmpty()) return current.isEmpty() ? List.of() : clear(edit);
		boolean binary = isBinding(e) || isSuccession(e) || isFlow(e);
		if (binary && wanted.size() != 2) throw edit.refuse("this has exactly two ends");
		if (wanted.size() < 2) throw edit.refuse("a connection needs at least two ends");
		if (current.isEmpty()) return add(edit, wanted);
		if (current.size() != wanted.size()) return rewrite(edit, current, wanted);
		List<Splice> splices = new ArrayList<>();
		for (int i = 0; i < wanted.size(); i++) {
			Element.End end = current.get(i);
			if (end.start < 0) splices.addAll(lengthen(edit, end, wanted.get(i)));
			else splices.addAll(change(edit, end, wanted.get(i)));
		}
		return splices;
	}

	private static List<Splice> change(FieldEdit edit, Element.End end, Map<?, ?> wanted) {
		List<Splice> splices = new ArrayList<>();
		Object feature = wanted.get("feature");
		boolean same = names(feature, end.ref, end.element);
		if (end.ref == null) {
			if (same && part(edit, wanted, "name").isEmpty() && part(edit, wanted, "multiplicity").isEmpty()) return splices;
			throw edit.refuse("the step at this end is declared right here; select that step in the model tree and change it there");
		}
		if (!same) {
			splices.add(edit.replace(end.ref.start(), end.ref.end(),
					BehaviorValues.reference(edit, feature, edit.element.owner)));
		}
		Element.Multiplicity multiplicity = end.multiplicity;
		String name = part(edit, wanted, "name");
		if (!name.equals(Objects.toString(end.name, ""))) {
			boolean first = multiplicity != null && multiplicity.start == end.start;
			int from = end.name == null ? end.ref.start()
					: first ? BehaviorValues.skip(edit.text(), multiplicity.end) : end.start;
			splices.add(edit.replace(from, end.ref.start(), name.isEmpty() ? "" : edit.name(name) + " ::> "));
		}
		String bounds = part(edit, wanted, "multiplicity");
		if (bounds.isEmpty()) {
			if (multiplicity != null) {
				int to = multiplicity.start == end.start ? BehaviorValues.skip(edit.text(), multiplicity.end) : -1;
				splices.add(to < 0 ? edit.erase(multiplicity.start, multiplicity.end)
						: edit.replace(multiplicity.start, to, ""));
			}
		} else if (multiplicity == null) {
			splices.add(edit.replace(end.end, end.end, " " + edit.multiplicity(bounds)));
		} else if (!bounds.equals(multiplicity.text)) {
			splices.add(edit.replace(multiplicity.start, multiplicity.end, edit.multiplicity(bounds)));
		}
		return splices;
	}

	/** An end taken from the step before is written out when it has to say something else. */
	private static List<Splice> lengthen(FieldEdit edit, Element.End end, Map<?, ?> wanted) {
		Element e = edit.element;
		if (names(wanted.get("feature"), end.ref, end.element) && part(edit, wanted, "name").isEmpty()
				&& part(edit, wanted, "multiplicity").isEmpty()) {
			return List.of();
		}
		if (e.mark("else") != null) throw edit.refuse("the otherwise branch starts at the decision before it");
		if (e.ends.stream().anyMatch(x -> x.role.equals("target") && x.start < 0)) {
			throw edit.refuse("the step this leads to is declared right here, so its start is the step before");
		}
		String first = "first " + written(edit, wanted);
		Element.Mark accept = e.mark("accept");
		Element.Mark guard = e.mark("guard");
		Element.Mark next = accept != null ? accept : guard != null ? guard : e.mark("then");
		if (next == null) throw edit.refuse("the start of this cannot be written here");
		if (e.metaclass.equals("TransitionUsage")) {
			boolean transition = accept != null || e.mark("effect") != null || BehaviorValues.isState(e.owner);
			first = (transition ? "transition " : "succession ") + first;
		}
		return List.of(BehaviorValues.clause(edit, next.start(), first));
	}

	/** One end as it is newly written. */
	private static String written(FieldEdit edit, Map<?, ?> end) {
		String name = part(edit, end, "name");
		String multiplicity = part(edit, end, "multiplicity");
		return (name.isEmpty() ? "" : edit.name(name) + " ::> ")
				+ BehaviorValues.reference(edit, end.get("feature"), edit.element.owner)
				+ (multiplicity.isEmpty() ? "" : " " + edit.multiplicity(multiplicity));
	}

	private static String list(FieldEdit edit, List<String> ends) {
		if (ends.size() > 2) return "(" + String.join(", ", ends) + ")";
		return String.join(isBinding(edit.element) ? " = " : " to ", ends);
	}

	private static List<Splice> rewrite(FieldEdit edit, List<Element.End> current, List<Map<?, ?>> wanted) {
		Element.Mark mark = edit.element.mark("ends");
		if (mark == null) throw edit.refuse("ends declared as members are added and removed as members");
		List<String> ends = new ArrayList<>();
		for (Map<?, ?> end : wanted) {
			Element.End kept = current.stream().filter(x -> x.start >= 0 && names(end.get("feature"), x.ref, x.element)
					&& part(edit, end, "name").equals(Objects.toString(x.name, ""))
					&& part(edit, end, "multiplicity").equals(x.multiplicity == null ? "" : x.multiplicity.text))
					.findFirst().orElse(null);
			ends.add(kept == null ? written(edit, end) : edit.text().substring(kept.start, kept.end));
		}
		return List.of(edit.replace(mark.start(), mark.end(), list(edit, ends)));
	}

	private static List<Splice> add(FieldEdit edit, List<Map<?, ?>> wanted) {
		Element e = edit.element;
		String word = switch (e.metaclass) {
			case "ConnectionUsage", "InterfaceUsage" -> "connect ";
			case "AllocationUsage" -> "allocate ";
			case "BindingConnectorAsUsage" -> "bind ";
			default -> "from ";
		};
		String ends = list(edit, wanted.stream().map(end -> written(edit, end)).toList());
		return List.of(BehaviorValues.clause(edit, edit.headEnd(), word + ends));
	}

	/** Removes the clause that names the ends. */
	private static List<Splice> clear(FieldEdit edit) {
		Element e = edit.element;
		Element.Mark ends = e.mark("ends");
		Element.Mark keyword = e.mark("keyword");
		String kind = keyword == null ? "" : edit.text().substring(keyword.start(), keyword.end());
		if (ends == null || isBinding(e) || isSuccession(e) || kind.equals("connect") || kind.equals("allocate")) {
			throw edit.refuse("what is written here is nothing but its two ends; delete it instead");
		}
		Element.Mark word = e.mark("connect") != null ? e.mark("connect") : e.mark("from");
		return List.of(edit.erase(word == null ? ends.start() : word.start(), ends.end()));
	}

	/* ---- what a flow carries ---- */

	private static List<Splice> payload(FieldEdit edit) {
		Element e = edit.element;
		if (!isFlow(e)) throw edit.refuse("only a flow or a message carries something");
		Map<?, ?> value = BehaviorValues.object(edit, edit.value);
		Element payload = e.children.stream()
				.filter(c -> "payload".equals(c.role) || c.metaclass.equals("PayloadFeature")).findFirst().orElse(null);
		Element.Mark of = e.mark("of");
		if (payload == null) {
			if (value == null) return List.of();
			String words = "of " + BehaviorClauses.payload(edit, value, e.owner);
			Element.Mark from = e.mark("from");
			Element.Mark ends = e.mark("ends");
			if (from != null) return List.of(BehaviorValues.clause(edit, from.start(), words));
			// 'flow a to b' is lengthened to 'flow of X from a to b'.
			if (ends != null) return List.of(BehaviorValues.clause(edit, ends.start(), words + " from"));
			return List.of(BehaviorValues.clause(edit, edit.headEnd(), words));
		}
		if (value == null) {
			if (of == null) throw edit.refuse("what is carried is written as a member here; delete that member");
			return List.of(edit.erase(of.start(), of.end()));
		}
		return BehaviorClauses.payload(edit, payload, value, e.owner);
	}
}
