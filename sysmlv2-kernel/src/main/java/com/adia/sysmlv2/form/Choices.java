package com.adia.sysmlv2.form;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.Refs;
import com.adia.sysmlv2.resolve.Workspace;

/**
 * What may be chosen for a field, or a part of one, of an element or of one still to be made. Every text offered is
 * accepted by {@code set} at that place.
 */
public final class Choices {
	private static final List<String> ACTION_PARTS = List.of("action", "sends", "via", "to", "target", "value", "type");
	private static final Map<String, List<String>> PARTS = Map.of("trigger", List.of("type", "via", "expression"),
			"payload", List.of("type"), "effect", ACTION_PARTS, "entry", ACTION_PARTS, "do", ACTION_PARTS, "exit",
			ACTION_PARTS, "step", ACTION_PARTS);
	private static final List<String> CARRIED = List.of("ItemDefinition", "AttributeDefinition", "PartDefinition",
			"EnumerationDefinition", "OccurrenceDefinition");
	/** Usages that are also usages of the one named. */
	private static final Map<String, List<String>> ALSO = Map.of("ActionUsage",
			List.of("PerformActionUsage", "CalculationUsage", "AcceptActionUsage", "SendActionUsage",
					"AssignmentActionUsage", "IfActionUsage", "WhileLoopActionUsage", "ForLoopActionUsage",
					"TerminateActionUsage"),
			"StateUsage", List.of("ExhibitStateUsage"), "ConstraintUsage", List.of("AssertConstraintUsage"),
			"UseCaseUsage", List.of("IncludeUseCaseUsage"), "OccurrenceUsage",
			List.of("EventOccurrenceUsage", "ItemUsage", "PartUsage"));
	private static final List<String> SCALARS = List.of("Real", "Integer", "Boolean", "String", "Natural");

	private final Element element;
	private final ChoicesScope scope;
	private final List<String> path;
	private final List<Object> groups = new ArrayList<>();

	private Choices(Workspace workspace, Element element, boolean draft, List<String> path) {
		this.element = element;
		this.scope = new ChoicesScope(workspace, element, draft);
		this.path = path;
	}

	/** {@code {groups: [{id, title, items}]}} for the element {@code id}, or for a new one of {@code kind}. */
	public static Map<String, Object> of(Workspace workspace, String id, String ownerId, String kind, String field,
			List<String> path) {
		Element element = kind == null ? Forms.element(workspace, id) : Forms.draftElement(workspace, ownerId, kind);
		if (field.startsWith(Inherited.FIELD) && kind == null) {
			Choices choices = new Choices(workspace, element, false, path);
			choices.inherited(field);
			return Json.object("groups", choices.groups);
		}
		int dot = field.startsWith("feature:") ? -1 : field.indexOf('.');
		String base = dot < 0 ? field : field.substring(0, dot);
		String part = dot < 0 ? null : field.substring(dot + 1);
		if (part != null && !PARTS.getOrDefault(base, List.of()).contains(part)) {
			throw ApiException.badRequest("unknown part '" + field + "'");
		}
		Field asked = Forms.read(workspace, element, kind != null).field(base);
		if (asked == null) throw ApiException.badRequest("this element has no field '" + base + "'");
		Choices choices = new Choices(workspace, element, kind != null, path);
		if (asked.kind.equals("trigger")) choices.trigger(part == null ? "via" : part);
		else if (asked.kind.equals("action")) choices.action(part == null ? "action" : part);
		else if (asked.kind.equals("payload")) choices.definitions(CARRIED, e -> true);
		else choices.field(asked);
		return Json.object("groups", choices.groups);
	}

	static Map<String, Object> item(String label, String insert, String targetId, String detail, boolean more) {
		return Json.object("label", label, "insert", insert, "targetId", targetId, "detail", detail, "more", more);
	}

	private void group(String id, String title, List<Object> items) {
		if (!items.isEmpty()) groups.add(Json.object("id", id, "title", title, "items", items));
	}

	/* ---- the fields ---- */

	private void field(Field field) {
		switch (field.name) {
			case "ends" -> ends();
			case "redefines" -> redefinable();
			case "crosses" -> crossable();
			case "initialState" -> features(Choices::isState, scope.scope,
					new ArrayList<>(scope.members(element).values()));
			case "via" -> features(Choices::isPort);
			case "to" -> features(Choices::isReceiver);
			case "assigned" -> features(Choices::isValue);
			case "terminates" -> features(e -> isValue(e) || isAction(e));
			case "condition", "filters" -> {
				if (Facts.isFilter(element) || element.isImport()) {
					group("values", "Values", ChoicesExpression.classifications(scope));
					group("operators", "Signs", ChoicesExpression.operators());
				} else expression();
			}
			case "sends" -> sends();
			case "value" -> value();
			case "expression", "guard", "until", "newValue", "loopOver" -> expression();
			default -> {
				if (field.kind.equals("references")) references(field);
				else if (field.kind.equals("expression")) expression();
			}
		}
	}

	private void trigger(String part) {
		if (part.equals("type")) definitions(CARRIED, e -> true);
		else if (part.equals("via")) features(Choices::isPort);
		else expression();
	}

	private void action(String part) {
		switch (part) {
			case "action" -> features(Choices::isAction);
			case "sends" -> sends();
			case "via" -> features(Choices::isPort);
			case "to" -> features(Choices::isReceiver);
			case "target" -> features(Choices::isValue);
			case "type" -> definitions(List.of("ActionDefinition", "CalculationDefinition"), e -> true);
			default -> expression();
		}
	}

	/* ---- kinds of features ---- */

	private static boolean isUsage(Element e) {
		return e.isFeature() && !Facts.isConnector(e) && !Facts.isMetadata(e) && !Facts.isNode(e);
	}

	private static boolean isPort(Element e) {
		return e.metaclass.equals("PortUsage");
	}

	private static boolean isState(Element e) {
		return e.metaclass.equals("StateUsage") || e.metaclass.equals("ExhibitStateUsage");
	}

	private static boolean isAction(Element e) {
		return e.metaclass.equals("ActionUsage") || ALSO.get("ActionUsage").contains(e.metaclass);
	}

	private static boolean isValue(Element e) {
		return isUsage(e) && !isState(e) && !isAction(e) && !Facts.isRequirement(e);
	}

	private static boolean isReceiver(Element e) {
		return isValue(e) && !e.metaclass.equals("AttributeUsage") && !e.metaclass.equals("EnumerationUsage");
	}

	private static boolean isStep(Element e) {
		return isAction(e) || Facts.isNode(e);
	}

	private String detail(Element e) {
		String word = Words.label(e, Words.kind(e));
		return e.types.isEmpty() ? word : word + " : " + e.types.get(0).text;
	}

	/* ---- features, with what is inside them ---- */

	private void features(Predicate<Element> wanted) {
		features(wanted, scope.from, scope.visible(scope.from, Element::isFeature));
	}

	/**
	 * The features to start from, or, with a path, the members of the feature it opens. An item can be opened when
	 * something that fits is inside it.
	 */
	private void features(Predicate<Element> wanted, Element from, List<Element> start) {
		group("features", path.isEmpty() ? "In this model" : "Inside " + String.join(".", path),
				featureItems(wanted, from, start));
	}

	private List<Object> featureItems(Predicate<Element> wanted, Element from, List<Element> start) {
		List<Object> items = new ArrayList<>();
		Map<String, Element> here = new LinkedHashMap<>();
		Map<String, String> inserts = new LinkedHashMap<>();
		for (Element e : start) {
			String insert = scope.name(e, from);
			if (insert == null || e == scope.self || !wanted.test(e) && !scope.inside(e, wanted)) continue;
			// Labels name the steps of a path, so that they are told apart.
			String label = here.containsKey(e.name) ? insert : e.name;
			here.put(label, e);
			inserts.put(label, insert);
		}
		String prefix = "";
		for (String step : path) {
			Element opened = here.get(step);
			if (opened == null) return items;
			prefix = inserts.get(step) + ".";
			here = new LinkedHashMap<>();
			inserts = new LinkedHashMap<>();
			for (Element e : scope.members(opened).values()) {
				if (!e.isFeature() || e == scope.self || !e.visibility.equals("public")
						|| !wanted.test(e) && !scope.inside(e, wanted)) continue;
				here.put(e.name, e);
				inserts.put(e.name, prefix + ChoicesScope.written(e.name, scope.scope));
			}
		}
		for (Map.Entry<String, Element> found : here.entrySet()) {
			Element e = found.getValue();
			boolean more = scope.inside(e, wanted);
			// A feature that does not fit itself stands only for what is inside it.
			String insert = inserts.get(found.getKey());
			if (!wanted.test(e)) {
				items.add(Json.object("label", found.getKey(), "insert", insert, "targetId", e.id, "detail", detail(e),
						"more", more));
				continue;
			}
			items.add(item(found.getKey(), insert, e.id, detail(e), more));
		}
		return items;
	}

	/* ---- ends ---- */

	private void ends() {
		Element owner = element.owner;
		if (Facts.isSuccession(element) || Facts.isTransition(element)) {
			steps(owner);
			return;
		}
		Predicate<Element> wanted = switch (element.metaclass) {
			case "InterfaceUsage" -> Choices::isPort;
			case "BindingConnectorAsUsage", "BindingConnector" -> Choices::isValue;
			// Anything can be allocated; a connection or a flow joins things, not behaviour or conditions.
			case "AllocationUsage" -> Choices::isUsage;
			default -> e -> isValue(e) && !e.metaclass.endsWith("ConstraintUsage")
					&& !e.metaclass.equals("RenderingUsage");
		};
		features(wanted);
	}

	/** A succession or transition runs between the steps or states of the body it stands in. */
	private void steps(Element owner) {
		boolean states = owner != null && Facts.isStateBody(owner);
		Predicate<Element> wanted = states ? Choices::isState
				: owner != null && (isAction(owner) || Facts.isAction(owner) || Facts.isCase(owner)) ? Choices::isStep
						: e -> isStep(e) || isState(e) || e.metaclass.endsWith("OccurrenceUsage");
		List<Element> local = owner == null ? List.of() : new ArrayList<>(scope.members(owner).values());
		if (owner == null || owner.isNamespaceOnly()) local = scope.visible(scope.from, Element::isFeature);
		List<Object> items = featureItems(wanted, scope.from, local);
		if (path.isEmpty()) {
			for (String word : states ? new String[] { "done" } : new String[] { "start", "done" }) {
				com.adia.sysmlv2.model.Ref ref = new com.adia.sysmlv2.model.Ref();
				ref.segments.add(new com.adia.sysmlv2.model.Ref.Segment(word, 0, 0, false));
				Element found = owner == null || owner.isNamespaceOnly() ? null
						: scope.resolver.resolve(ref, scope.from, scope.self);
				if (found != null && found.isLibrary) {
					items.add(item(word, word, null, word.equals("start") ? "Where it begins" : "Where it ends", false));
				}
			}
		}
		group("features", states ? "States" : "Steps", items);
	}

	/* ---- redefining and crossing ---- */

	private void redefinable() {
		Element owner = element.owner;
		if (owner == null || owner.index == null || !path.isEmpty()) return;
		Set<String> own = new HashSet<>();
		owner.children.forEach(c -> own.add(c == element || c.name == null ? "" : c.name));
		List<Object> items = new ArrayList<>();
		for (Element e : scope.inherited(owner).values()) {
			if (own.contains(e.name) || !fits(e, List.of(element.metaclass))) continue;
			// Read among what the owner inherits, so the plain name is the right one.
			items.add(item(e.name, ChoicesScope.written(e.name, scope.scope), e.id, detail(e), false));
		}
		group("features", "Inherited", items);
	}

	/** The features reached through the other ends of the connection. */
	private void crossable() {
		Element owner = element.owner;
		if (owner == null) return;
		List<Object> items = new ArrayList<>();
		for (Element end : owner.children) {
			if (end == element || !end.isEnd || end.name == null) continue;
			for (Element e : scope.members(end).values()) {
				if (!fits(e, List.of(element.metaclass))) continue;
				String chain = ChoicesScope.written(end.name, scope.scope) + "." + ChoicesScope.written(e.name, scope.scope);
				items.add(item(chain, chain, e.id, detail(e), false));
			}
		}
		group("features", "Through the other end", items);
	}

	/* ---- references ---- */

	private static boolean fits(Element e, List<String> metaclasses) {
		if (metaclasses.contains("Element") || metaclasses.contains(e.metaclass)) return true;
		return metaclasses.stream().anyMatch(m -> ALSO.getOrDefault(m, List.of()).contains(e.metaclass));
	}

	@SuppressWarnings("unchecked")
	private void references(Field field) {
		Object refers = field.detail("refers");
		if (refers == null) return;
		List<String> metaclasses = (List<String>) ((Map<String, Object>) refers).get("metaclasses");
		boolean definitions = metaclasses.stream().anyMatch(m -> m.endsWith("Definition") || m.equals("Metaclass"));
		// A part of itself, without saying 'ref', would never end.
		Set<Element> around = new HashSet<>();
		for (Element e = element.isReference ? null : element.owner; e != null; e = e.owner) around.add(e);
		if (metaclasses.contains("Element")) {
			anything();
		} else if (definitions) {
			Predicate<Element> allowed = field.name.equals("specializes") ? this::noCycle : e -> !around.contains(e);
			// Only a definition that has what is already used of the element keeps the model valid.
			Set<List<String>> needed = field.name.equals("typedBy") && scope.self != null ? needed(scope.workspace, element)
					: Set.of();
			boolean typing = field.name.equals("typedBy") && scope.self != null;
			definitions(metaclasses, allowed.and(e -> declares(scope.workspace, e, needed) && !(typing && captures(e))));
		} else if ("variant".equals(element.role)) {
			names(e -> fits(e, metaclasses) && noCycle(e));
		} else {
			features(e -> fits(e, metaclasses) && noCycle(e));
		}
	}

	/** True if a name written in the element would come to mean a member of this definition instead. */
	private boolean captures(Element definition) {
		Map<String, Element> members = scope.members(definition);
		Set<Element> own = new HashSet<>();
		element.types.forEach(t -> {
			if (t.target != null) own.addAll(scope.members(t.target).values());
		});
		boolean[] captured = { false };
		Refs.forEach(element, (by, ref) -> {
			Element meant = ref.segments.get(0).target;
			Element other = members.get(ref.segments.get(0).name);
			if (meant == null || other == null || other == meant || own.contains(meant)) return;
			Element around = meant;
			while (around != null && around != element) around = around.owner;
			if (around == null) captured[0] = true;
		});
		return captured[0];
	}

	/** The paths that lead through the element into its definition and that something in the model uses. */
	static Set<List<String>> needed(Workspace workspace, Element element) {
		Set<List<String>> needed = new HashSet<>();
		if (element.types.isEmpty()) return needed;
		for (Element root : workspace.roots) {
			Refs.forEach(root, (by, ref) -> {
				for (int i = 0; i + 1 < ref.segments.size(); i++) {
					Element used = ref.segments.get(i + 1).target;
					if (ref.segments.get(i).target == element && used != null && used.owner != element) {
						needed.add(ref.segments.subList(i + 1, ref.segments.size()).stream().map(s -> s.name).toList());
					}
				}
			});
		}
		for (Element child : element.children) {
			// A value of a metadata feature, or a redefinition, names a feature of the definition.
			if (Facts.isMetadata(element) && child.value != null && child.name != null) needed.add(List.of(child.name));
			child.redefines.forEach(ref -> needed.add(List.of(ref.simpleName())));
		}
		return needed;
	}

	static boolean declares(Workspace workspace, Element definition, Set<List<String>> paths) {
		ChoicesScope scope = new ChoicesScope(workspace, definition, false);
		for (List<String> path : paths) {
			Element at = definition;
			for (String name : path) {
				at = scope.members(at).get(name);
				if (at == null) return false;
			}
		}
		return true;
	}

	/** 'variant x;' takes a name only, so nothing is opened. */
	private void names(Predicate<Element> wanted) {
		if (!path.isEmpty()) return;
		List<Object> items = new ArrayList<>();
		for (Element e : scope.visible(scope.from, Element::isFeature)) {
			String insert = wanted.test(e) ? scope.name(e, scope.from) : null;
			if (insert != null) items.add(item(e.name, insert, e.id, detail(e), false));
		}
		group("features", "In this model", items);
	}

	/** Not one that already builds on the element: that would go round in a circle. */
	private boolean noCycle(Element e) {
		return scope.self == null || e != scope.self && !scope.resolver.conforms(e, scope.self);
	}

	private void definitions(List<String> metaclasses, Predicate<Element> allowed) {
		List<Object> items = new ArrayList<>();
		for (Element e : scope.workspace.elements) {
			if (e == scope.self || e.name == null || !metaclasses.contains(e.metaclass) || !allowed.test(e)) continue;
			String insert = scope.name(e, scope.from);
			if (insert != null) items.add(item(e.name, insert, e.id, detail(e), false));
		}
		group("definitions", "In this model", items);
		if (metaclasses.contains("AttributeDefinition")) {
			List<Object> scalars = new ArrayList<>();
			for (String name : SCALARS) {
				Element found = scope.resolver.find("ScalarValues::" + name);
				String insert = found == null || !allowed.test(found) ? null : scope.name(found, scope.from);
				if (insert != null) scalars.add(item(name, insert, found.id, "Standard value", false));
			}
			group("libraries", "Standard library", scalars);
		}
	}

	/** Any element, as for an import, a note about something or a dependency. */
	private void anything() {
		if (!path.isEmpty()) return;
		Set<Element> around = new HashSet<>();
		// An import of the namespace it stands in, or a name for an owner of its own, leads round in a circle.
		if (element.isImport() || Facts.isAlias(element)) {
			for (Element e = element.owner; e != null; e = e.owner) around.add(e);
		}
		List<Object> items = new ArrayList<>();
		for (Element e : scope.workspace.elements) {
			if (e == scope.self || !ChoicesScope.nameable(e) || Facts.isAlias(e) || around.contains(e)) continue;
			String insert = scope.name(e, scope.from);
			// What an import itself brings in cannot be named short by it.
			if (insert != null && element.isImport() && broughtIn(e)) insert = qualified(e);
			if (insert != null) items.add(item(e.name, insert, e.id, detail(e), false));
		}
		group("model", "In this model", items);
		if (element.isImport() || Facts.isAlias(element)) {
			List<Object> packages = new ArrayList<>();
			for (Element root : scope.workspace.library.roots()) {
				for (Element e : root.children) {
					if (e.name != null) packages.add(item(e.name, ChoicesScope.written(e.name, scope.scope), e.id,
							"Standard library", false));
				}
			}
			group("libraries", "Standard library", packages);
		}
	}

	private boolean broughtIn(Element e) {
		if (element.target == null || element.target.target == null) return false;
		for (Element around = e.owner; around != null; around = around.owner) {
			if (around == element.target.target) return true;
		}
		return false;
	}

	private String qualified(Element e) {
		List<String> names = new ArrayList<>();
		for (Element at = e; at != null && at.owner != null && at.name != null; at = at.owner) {
			names.add(0, ChoicesScope.written(at.name, scope.scope));
		}
		return String.join("::", names);
	}

	/* ---- expressions ---- */

	/** A value; of a feature defined by a list, the values of that list come first. */
	private void value() {
		value(element);
	}

	private void value(Element feature) {
		Element list = path.isEmpty() ? ChoicesExpression.listOf(scope, feature) : null;
		if (list != null) group("values", "Values of " + list.name, ChoicesExpression.valuesOf(scope, list));
		QuantityCatalogue.Entry quantity = list == null && path.isEmpty()
				? QuantityCatalogue.quantityOf(scope.workspace.library, scope.resolver, feature) : null;
		expression(list, quantity);
	}

	/** As for the value of the inherited feature; a subject takes what is of its type. */
	private void inherited(String field) {
		Inherited.Item item = Inherited.find(scope.resolver, element, field);
		if (item == null || item.isCondition()) throw ApiException.badRequest("this element has no field '" + field + "'");
		if (!item.isSubject()) {
			value(item.feature());
			return;
		}
		Ref type = Inherited.type(scope.resolver, item.feature());
		Element wanted = type == null ? null : type.target;
		features(e -> isValue(e) && !e.metaclass.equals("AttributeUsage")
				&& (wanted == null || scope.resolver.conforms(e, wanted)));
	}

	private void expression() {
		expression(null, null);
	}

	private void expression(Element listed, QuantityCatalogue.Entry quantity) {
		Predicate<Element> value = e -> isValue(e) || e.metaclass.endsWith("ConstraintUsage");
		features(value);
		if (!path.isEmpty()) return;
		group("values", "Values", ChoicesExpression.values(scope, listed));
		group("functions", "Functions", ChoicesExpression.functions(scope));
		group("units", quantity == null ? "Units" : "Units of " + quantity.definition().name,
				ChoicesExpression.units(scope, quantity));
		group("operators", "Signs", ChoicesExpression.operators());
	}

	/** What is sent is a feature, or a new item or value of a definition. */
	private void sends() {
		List<Object> items = new ArrayList<>();
		for (Element e : scope.workspace.elements) {
			if (!path.isEmpty()) break;
			if (e.name == null || !e.metaclass.equals("ItemDefinition") && !e.metaclass.equals("AttributeDefinition")) continue;
			String insert = scope.name(e, scope.scope);
			if (insert != null) items.add(item("new " + e.name, "new " + insert + "()", e.id, detail(e), false));
		}
		group("new", "A new one", items);
		expression();
	}
}
