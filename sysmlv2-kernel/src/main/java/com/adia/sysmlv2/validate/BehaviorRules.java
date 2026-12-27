package com.adia.sysmlv2.validate;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.Ids;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.Repair;
import com.adia.sysmlv2.validate.ModelFacts.Edge;

/** State machines and the control flow of actions. */
final class BehaviorRules extends Rules {
	private final ModelFacts facts;
	/** Edges by the element that owns them, by their source and by their target. */
	private final Map<Element, List<Edge>> owned = new IdentityHashMap<>();
	private final Map<Element, List<Edge>> departing = new IdentityHashMap<>();
	private final Map<Element, List<Edge>> arriving = new IdentityHashMap<>();
	private final Set<Element> flowTargets = Collections.newSetFromMap(new IdentityHashMap<>());

	BehaviorRules(ModelFacts facts) {
		super(facts.workspace);
		this.facts = facts;
	}

	void run() {
		for (Edge edge : facts.edges()) {
			owned.computeIfAbsent(edge.edge().owner, k -> new ArrayList<>()).add(edge);
			if (edge.source() != null) departing.computeIfAbsent(edge.source(), k -> new ArrayList<>()).add(edge);
			if (edge.target() != null) arriving.computeIfAbsent(edge.target(), k -> new ArrayList<>()).add(edge);
		}
		flows();
		for (Element e : facts.elements) {
			if (isState(e)) states(e);
			else if (e.metaclass.equals("ActionDefinition") || e.metaclass.equals("ActionUsage")) actions(e);
			else if (e.metaclass.equals("DecisionNode")) decision(e);
		}
		conflicts();
	}

	private static boolean isState(Element e) {
		return e.metaclass.equals("StateDefinition") || e.metaclass.equals("StateUsage")
				|| e.metaclass.equals("ExhibitStateUsage");
	}

	private List<Edge> edgesOf(List<Element> types) {
		List<Edge> found = new ArrayList<>();
		for (Element type : types) found.addAll(owned.getOrDefault(type, List.of()));
		return found;
	}

	private static boolean isStart(Edge edge) {
		return edge.source() != null && "entry".equals(edge.source().role) || "start".equals(edge.sourceName());
	}

	/* ---- state machines ---- */

	private void states(Element machine) {
		if (machine.isParallel) return;
		List<Element> own = machine.children.stream()
				.filter(c -> (c.metaclass.equals("StateUsage") || c.metaclass.equals("ExhibitStateUsage"))
						&& c.role == null && c.references.isEmpty())
				.toList();
		if (own.isEmpty()) return;
		List<Element> closure = facts.closure(machine);
		List<Element> initials = new ArrayList<>();
		for (Edge edge : edgesOf(closure)) {
			if (isStart(edge) && edge.target() != null) initials.add(edge.target());
		}
		for (Element type : closure) {
			for (Element child : type.children) {
				if ("initial".equals(child.role) && child.target != null && child.target.target != null) {
					initials.add(child.target.target);
				}
			}
		}
		// Every substate, also inherited ones, so that a transition can be followed from one to another.
		Map<Element, Element> states = new IdentityHashMap<>();
		for (Element type : closure) {
			for (Element child : type.children) {
				if (child.metaclass.equals("StateUsage") || child.metaclass.equals("ExhibitStateUsage")) {
					for (Element origin : facts.resolver.origins(child)) states.put(origin, child);
					states.put(child, child);
				}
			}
		}
		Map<Element, List<Element>> next = new IdentityHashMap<>();
		Set<Element> reached = Collections.newSetFromMap(new IdentityHashMap<>());
		Set<Element> left = Collections.newSetFromMap(new IdentityHashMap<>());
		List<Element> pending = new ArrayList<>();
		for (Element initial : initials) {
			Element state = substate(states, initial);
			if (state != null && reached.add(state)) pending.add(state);
		}
		boolean transitions = false;
		boolean leaves = departing.containsKey(machine);
		// Only the edges that start or end in one of the substates matter here.
		Set<Edge> touching = new LinkedHashSet<>();
		for (Element state : states.values()) {
			Elements.walk(state, false, e -> {
				touching.addAll(departing.getOrDefault(e, List.of()));
				touching.addAll(arriving.getOrDefault(e, List.of()));
			});
		}
		for (Edge edge : touching) {
			Element source = substate(states, edge.source());
			Element target = substate(states, edge.target());
			if (source != null && (source != target || edge.source() == source)) {
				left.add(source);
				transitions = true;
			}
			if (target == null) continue;
			transitions = true;
			if (source != null) next.computeIfAbsent(source, k -> new ArrayList<>()).add(target);
			else if (reached.add(target)) pending.add(target);
		}
		for (int i = 0; i < pending.size(); i++) {
			for (Element target : next.getOrDefault(pending.get(i), List.of())) {
				if (reached.add(target)) pending.add(target);
			}
		}
		if (initials.isEmpty()) {
			report("warning", "STATE_NO_INITIAL",
					"the state machine '" + ModelFacts.name(machine) + "' has no initial state", machine,
					"Add 'entry; then " + ModelFacts.name(own.get(0)) + ";' to its body.");
			offerStart(machine, own, next);
		}
		for (Element state : own) {
			if (state.name == null || !state.redefines.isEmpty()) continue;
			if (!initials.isEmpty() && !reached.contains(state)) {
				report("warning", "STATE_UNREACHABLE", "the state '" + state.name + "' can never be entered", state,
						"Add a transition into '" + state.name + "' from a state that can be reached, or delete it.");
			} else if (transitions && !leaves && reached.contains(state) && !left.contains(state)
					&& !state.name.equals("done") && !state.name.equals("final")) {
				report("info", "STATE_DEAD_END", "the state '" + state.name + "' cannot be left", state, null);
			}
		}
	}

	/**
	 * Offers as start each state, up to three, from which all others are reached, so that no state becomes
	 * unreachable by the choice.
	 */
	private void offerStart(Element machine, List<Element> own, Map<Element, List<Element>> next) {
		if (machine.bodyStart < 0 || own.size() > 40
				|| machine.children.stream().anyMatch(c -> "entry".equals(c.role))) return;
		List<Repair> offered = new ArrayList<>(3);
		for (Element first : own) {
			if (offered.size() == 3 || first.name == null) continue;
			Set<Element> seen = Collections.newSetFromMap(new IdentityHashMap<>());
			List<Element> pending = new ArrayList<>(List.of(first));
			seen.add(first);
			for (int i = 0; i < pending.size(); i++) {
				for (Element target : next.getOrDefault(pending.get(i), List.of())) {
					if (seen.add(target)) pending.add(target);
				}
			}
			if (!seen.containsAll(own)) continue;
			String text = machine.file.text;
			String member = "entry; then " + Ids.quote(first.name) + ";";
			boolean lines = text.substring(machine.bodyStart, machine.bodyEnd).contains("\n");
			int line = text.lastIndexOf('\n', machine.start) + 1;
			int indent = line;
			while (indent < text.length() && (text.charAt(indent) == ' ' || text.charAt(indent) == '\t')) indent++;
			offered.add(Repair.replace("Start in '" + first.name + "': add '" + member + "'", machine.file,
					machine.bodyStart, machine.bodyStart,
					lines ? "\n" + text.substring(line, indent) + "\t" + member : " " + member));
		}
		int last = workspace.diagnostics.size() - 1;
		workspace.diagnostics.set(last, workspace.diagnostics.get(last).withRepairs(offered));
	}

	/** The substate that is or holds the element, or null. */
	private static Element substate(Map<Element, Element> states, Element e) {
		for (Element up = e; up != null; up = up.owner) {
			Element found = states.get(up);
			if (found != null) return found;
		}
		return null;
	}

	private void conflicts() {
		Map<List<Object>, List<Element>> groups = new LinkedHashMap<>();
		for (Edge edge : facts.edges()) {
			Element transition = edge.edge();
			if (!transition.metaclass.equals("TransitionUsage") || edge.source() == null
					|| !isState(edge.source()) || !isState(transition.owner)) continue;
			String trigger = trigger(transition);
			if (trigger == null) continue;
			Element.End guard = ModelFacts.end(transition, "guard");
			String condition = guard == null ? "" : guard.text.replaceAll("\\s+", "");
			groups.computeIfAbsent(List.of(edge.source(), trigger, condition), k -> new ArrayList<>(1))
					.add(transition);
		}
		for (List<Element> group : groups.values()) {
			if (group.size() < 2) continue;
			Element first = group.get(0);
			Element second = group.get(1);
			report("warning", "TRANSITION_CONFLICT", "the transitions " + describe(first) + " and " + describe(second)
					+ " leave the same state on the same event without guards that tell them apart", second, null);
		}
	}

	private static String describe(Element transition) {
		return transition.name != null ? "'" + transition.name + "'"
				: "at line " + transition.file.position(transition.start)[0];
	}

	/** What a transition waits for, "" for nothing; null if that cannot be told. */
	private static String trigger(Element transition) {
		Element.End end = ModelFacts.end(transition, "trigger");
		if (end == null) return "";
		StringBuilder key = new StringBuilder();
		if (end.element != null) {
			if (end.element.types.isEmpty()) return null;
			for (Ref type : end.element.types) {
				if (type.target == null) return null;
				key.append(type.target.id).append(' ');
			}
		} else {
			key.append(end.text.replaceAll("\\s+", ""));
		}
		transition.extraExpressions.forEach(x -> key.append("via ")
				.append(transition.file.text, x.start, x.end));
		return key.toString();
	}

	/* ---- actions ---- */

	private void flows() {
		for (Element e : facts.elements) {
			if (!e.metaclass.equals("FlowUsage") && !e.metaclass.equals("SuccessionFlowUsage")) continue;
			Element.End target = ModelFacts.end(e, "target");
			if (target == null || target.ref == null) continue;
			for (Ref.Segment segment : target.ref.segments) {
				if (segment.target != null) flowTargets.add(segment.target);
			}
		}
	}

	private void actions(Element owner) {
		List<Element> closure = facts.closure(owner);
		List<Edge> edges = edgesOf(closure);
		boolean started = edges.stream().anyMatch(BehaviorRules::isStart) || closure.stream()
				.anyMatch(t -> t.children.stream().anyMatch(c -> "initial".equals(c.role)));
		if (edges.isEmpty() || !started) return;
		Set<Element> first = new HashSet<>();
		for (Element type : closure) {
			for (Element child : type.children) {
				if ("initial".equals(child.role) && child.target != null) first.add(child.target.target);
			}
		}
		for (Element node : owner.children) {
			if (!isNode(node) || first.contains(node) || flowTargets.contains(node) || arriving.containsKey(node)) {
				continue;
			}
			report("info", "ACTION_UNREACHABLE",
					"the action '" + ModelFacts.name(node) + "' has no incoming succession", node, null);
		}
	}

	private static boolean isNode(Element e) {
		boolean kind = switch (e.metaclass) {
			case "ActionUsage", "SendActionUsage", "AssignmentActionUsage", "IfActionUsage", "WhileLoopActionUsage",
					"ForLoopActionUsage", "TerminateActionUsage", "ForkNode", "JoinNode", "DecisionNode",
					"MergeNode" -> true;
			default -> false;
		};
		return kind && e.role == null && e.direction == null && e.references.isEmpty() && e.redefines.isEmpty()
				&& !e.isAbstract && !e.isReference;
	}

	private void decision(Element node) {
		List<Edge> out = owned.getOrDefault(node.owner, List.of()).stream().filter(edge -> edge.source() == node)
				.toList();
		if (out.size() < 2) return;
		boolean open = out.stream().map(Edge::edge).anyMatch(e -> ModelFacts.end(e, "guard") == null
				&& !e.file.text.startsWith("else", e.start));
		if (open) {
			String name = node.name != null ? "'" + node.name + "'" : "without a name";
			report("warning", "DECISION_GUARD", "a branch of the decision " + name + " has no guard", node,
					"Guard every branch: 'decide d; if x > 1 then b; else c;'.");
		}
	}
}
