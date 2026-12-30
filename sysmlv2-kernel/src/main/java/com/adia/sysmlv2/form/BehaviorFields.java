package com.adia.sysmlv2.form;

import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.edit.Places;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;

/** What actions, states and transitions do: triggers, guards, effects, loops and the actions of states. */
final class BehaviorFields {
	private BehaviorFields() {
	}

	static void read(Form form) {
		Element e = form.element;
		if ("entry".equals(e.role) || "do".equals(e.role) || "exit".equals(e.role) || "effect".equals(e.role)) {
			action(form, "step", "Does", "What this step does.", action(e));
		}
		switch (e.metaclass) {
			case "TransitionUsage" -> transition(form, e);
			case "SuccessionAsUsage" -> guard(form, e);
			case "AcceptActionUsage" -> trigger(form, e);
			case "SendActionUsage" -> send(form, e);
			case "AssignmentActionUsage" -> assignment(form, e);
			case "TerminateActionUsage" -> form.add("general", "terminates", "expression", text(e, "terminates"))
					.text("Ends", "What stops existing; nothing means the owner of the action.").set("expects", "feature");
			case "IfActionUsage" -> conditional(form, e);
			case "WhileLoopActionUsage" -> loop(form, e);
			case "ForLoopActionUsage" -> forLoop(form, e);
			default -> {
			}
		}
		if (Facts.isStateBody(e)) state(form, e);
	}

	/* ---- transitions and successions ---- */

	private static void transition(Form form, Element e) {
		trigger(form, e);
		boolean plain = between(e);
		if (plain) form.lastAdded().disable("Only a transition between states can wait for something.");
		guard(form, e);
		Element effect = e.ends.stream().filter(end -> end.role.equals("effect")).map(end -> end.element).findFirst()
				.orElse(null);
		action(form, "effect", "Then does", "What happens while the change is made.",
				effect == null ? null : action(effect));
		if (plain) form.lastAdded().disable("Only a transition between states can do something on the way.");
	}

	/** A guarded succession of actions, which has nothing but its condition and its ends. */
	private static boolean between(Element e) {
		return !Facts.isStateBody(e.owner)
				&& e.ends.stream().noneMatch(end -> end.role.equals("trigger") || end.role.equals("effect"));
	}

	private static void guard(Form form, Element e) {
		boolean declares = Facts.declaresTarget(e);
		String why = "The step this leads to is declared right here, so it follows without a condition.";
		form.add("general", "guard", "expression", ImportFields.expression(e, e.expression))
				.text("Only if", "The condition that has to be true for this to be taken.").set("expects", "boolean")
				.disableUnless(!declares, why);
		List<Element> siblings = e.owner == null ? List.of() : e.owner.children;
		boolean decided = false;
		for (int i = siblings.indexOf(e) - 1; i >= 0; i--) {
			Element before = siblings.get(i);
			if (Facts.isTransition(before)) continue;
			decided = before.metaclass.equals("DecisionNode");
			break;
		}
		form.add("general", "otherwise", "bool", e.mark("else") != null)
				.text("Otherwise", "Taken when none of the other branches of the decision is.")
				.disableUnless(!declares, why)
				.disableUnless(e.mark("guard") == null,
						"A branch with a condition cannot be the otherwise branch: clear 'Only if' first.")
				.disableUnless(decided || e.mark("else") != null,
						"Only a branch right after a decision can be the otherwise branch.");
	}

	/* ---- waiting and doing ---- */

	private static void trigger(Form form, Element e) {
		Map<String, Object> value = triggerValue(e);
		Field field = form.add("general", "trigger", "trigger", value)
				.text("Waits for", "What has to arrive or happen: something received, a time or a condition.");
		if (e.metaclass.equals("AcceptActionUsage")) {
			Element payload = e.children.stream().filter(c -> "payload".equals(c.role)).findFirst().orElse(null);
			// Without a type nothing in particular is received either.
			boolean anything = payload != null && (payload.types.isEmpty()
					|| payload.types.stream().anyMatch(r -> r.simpleName().equals("Anything")));
			field.ask().open(anything || value == null, "Accepts anything. Choose what is received.");
		}
	}

	private static Map<String, Object> triggerValue(Element e) {
		Element.End end = e.ends.stream().filter(x -> x.role.equals("trigger")).findFirst().orElse(null);
		if (end == null) return null;
		Map<String, Object> value;
		if (end.expr != null) {
			value = Json.object("on", end.name, "expression", ImportFields.expression(e, end.expr));
		} else {
			Element payload = end.element;
			if (payload == null) return null;
			value = Json.object("on", "receive");
			if (payload.declaredName != null) value.put("name", payload.declaredName);
			value.put("type", payload.types.isEmpty() ? null : Form.ref(payload.types.get(0)));
			if (payload.multiplicity != null) value.put("multiplicity", payload.multiplicity.text);
		}
		return put(value, "via", text(e, "via"));
	}

	/** An action as one value: what kind of doing it is and its details. */
	static Map<String, Object> action(Element a) {
		switch (a.metaclass) {
			case "SendActionUsage":
				return put(put(put(Json.object("do", "send"), "sends", end(a, "item")), "via", text(a, "via")), "to",
						text(a, "to"));
			case "AssignmentActionUsage":
				return Json.object("do", "assign", "target", end(a, "target"), "value", text(a, "newValue"));
			case "AcceptActionUsage": {
				Map<String, Object> out = Json.object("do", "accept");
				Map<String, Object> trigger = triggerValue(a);
				if (trigger != null) out.putAll(trigger);
				return out;
			}
			default:
				if (a.metaclass.equals("PerformActionUsage") && !a.references.isEmpty()) {
					return Json.object("do", "perform", "action", Form.ref(a.references.get(0)));
				}
				if (a.declaredName == null && a.types.isEmpty() && a.children.isEmpty() && a.mark("keyword") == null) {
					return Json.object("do", "nothing");
				}
				Map<String, Object> out = Json.object("do", "action");
				if (a.declaredName != null) out.put("name", a.declaredName);
				if (!a.types.isEmpty()) out.put("type", Form.ref(a.types.get(0)));
				return out;
		}
	}

	private static Map<String, Object> put(Map<String, Object> map, String key, String value) {
		if (!value.isEmpty()) map.put(key, value);
		return map;
	}

	private static void action(Form form, String name, String label, String help, Map<String, Object> value) {
		form.add("general", name, "action", value).text(label, help);
	}

	private static String text(Element e, String clause) {
		Expr x = Places.within(e, clause);
		return ImportFields.expression(e, x);
	}

	private static String end(Element e, String role) {
		for (Element.End end : e.ends) {
			if (end.role.equals(role) && end.expr != null) return ImportFields.expression(e, end.expr);
		}
		return "";
	}

	private static void send(Form form, Element e) {
		String sends = end(e, "item");
		form.add("general", "sends", "expression", sends).text("Sends", "What is sent, such as a new signal On().")
				.set("expects", "any").ask()
				.open(sends.isEmpty() || sends.equals("null"), "Sends nothing yet. Choose what is sent.");
		form.add("general", "via", "expression", text(e, "via")).text("Through", "The port it is sent through.")
				.set("expects", "feature");
		form.add("general", "to", "expression", text(e, "to")).text("To", "The receiver of what is sent.")
				.set("expects", "feature");
	}

	private static void assignment(Form form, Element e) {
		form.add("general", "assigned", "expression", end(e, "target"))
				.text("Changes", "The feature that gets a new value.").set("expects", "feature").required();
		form.add("general", "newValue", "expression", text(e, "newValue")).text("To the value", "The value it gets.")
				.set("expects", "any").required();
	}

	/* ---- choices and loops ---- */

	private static void conditional(Form form, Element e) {
		condition(form, e, "Only if", "The steps are done only when this is true.");
		List<Element> blocks = Facts.blocks(e);
		String other = blocks.size() < 2 ? "" : blocks.get(1).metaclass.equals("IfActionUsage") ? "if" : "steps";
		form.add("general", "else", "choice", other)
				.text("Otherwise", "What is done when the condition is false.")
				.choices("", "Nothing", "steps", "Other steps", "if", "Check another condition");
	}

	private static void condition(Form form, Element e, String label, String help) {
		String condition = ImportFields.expression(e, e.expression);
		form.add("general", "condition", "expression", condition).text(label, help).set("expects", "boolean").ask()
				.open(condition.equals("true"), "Always taken. Choose when this happens.")
				.open(condition.equals("false"), "Never happens. Choose when it does.");
	}

	private static void loop(Form form, Element e) {
		condition(form, e, "Repeat while", "The steps repeat as long as this is true; empty means without end.");
		form.add("general", "until", "expression", text(e, "until"))
				.text("Stop when", "The loop ends after a round in which this is true.").set("expects", "boolean");
	}

	private static void forLoop(Form form, Element e) {
		Element variable = Facts.loopVariable(e);
		form.add("general", "loopVariable", "text", variable == null ? "" : NameFields.text(variable.declaredName))
				.text("For each", "The name of the value of the current round.").required();
		form.add("general", "loopOver", "expression", text(e, "in"))
				.text("In", "The values to go through, such as 1..3.").set("expects", "any").required();
	}

	/* ---- states ---- */

	private static void state(Form form, Element e) {
		for (String[] role : new String[][] { { "entry", "On entry", "Done when the state is entered." },
				{ "do", "While in it", "Done as long as the state lasts." },
				{ "exit", "On exit", "Done when the state is left." } }) {
			Element sub = Facts.subaction(e, role[0]);
			action(form, role[0], role[1], role[2], sub == null ? null : action(sub));
		}
		Element start = Facts.start(e);
		List<Object> target = start == null ? List.of()
				: start.ends.stream().filter(end -> end.role.equals("target")).map(BehaviorFields::named).toList();
		form.add("general", "initialState", "references", target)
				.text("Starts in", "The state the machine is in first.").refers(List.of("StateUsage")).count(0, 1)
				.disableUnless(!e.isParallel, "A parallel state is in all of its states at once, so it starts in all of them.");
		form.add("general", "parallel", "bool", e.isParallel)
				.text("Parallel", "All its states are active at the same time.");
	}

	private static Object named(Element.End end) {
		if (end.ref != null) return Form.ref(end.ref);
		Element target = end.element;
		return Json.object("name", target == null ? "" : NameFields.text(target.name), "targetId",
				target == null ? null : target.id);
	}
}
