package com.adia.sysmlv2.form;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.resolve.Resolver;

/**
 * What a requirement, concern or case usage gets from what it is typed by or specializes: the subject, the attributes
 * and the conditions. The form shows them, {@code set} and {@code choices} find one again by the id of its field.
 */
public final class Inherited {
	public static final String FIELD = "inherited:";

	/** {@code own} is the member of the usage that redefines the feature, or null. */
	public record Item(Element feature, Element own) {
		public boolean isSubject() {
			return "subject".equals(feature.role);
		}

		public boolean isCondition() {
			return "assume".equals(feature.role) || "require".equals(feature.role);
		}
	}

	private Inherited() {
	}

	private static boolean applies(Element e) {
		return e.metaclass.equals("RequirementUsage") || e.metaclass.equals("ConcernUsage")
				|| e.metaclass.equals("ViewpointUsage") || e.metaclass.endsWith("CaseUsage");
	}

	/** The subject first, then the attributes, then the conditions. */
	public static List<Item> of(Resolver resolver, Element usage) {
		if (!applies(usage)) return List.of();
		List<Element> subjects = new ArrayList<>();
		List<Element> attributes = new ArrayList<>();
		List<Element> conditions = new ArrayList<>();
		for (Element general : generals(resolver, usage)) {
			for (Element child : general.children) {
				Item item = new Item(child, null);
				if (item.isSubject()) subjects.add(child);
				else if (item.isCondition()) conditions.add(child);
				else if (isAttribute(child)) attributes.add(child);
			}
		}
		List<Item> out = new ArrayList<>();
		resolver.unredefined(subjects).stream().limit(1).forEach(f -> out.add(new Item(f, ownSubject(usage))));
		Set<String> names = new LinkedHashSet<>();
		for (Element f : resolver.unredefined(attributes)) {
			if (names.add(f.name)) out.add(new Item(f, redefinition(resolver, usage, f)));
		}
		conditions.forEach(f -> out.add(new Item(f, null)));
		return out;
	}

	/** The item of the field {@code inherited:<id>}, or null. */
	public static Item find(Resolver resolver, Element usage, String field) {
		String id = field.substring(FIELD.length());
		return of(resolver, usage).stream().filter(i -> i.feature().id.equals(id)).findFirst().orElse(null);
	}

	private static Set<Element> generals(Resolver resolver, Element usage) {
		Set<Element> found = new LinkedHashSet<>();
		for (List<Ref> refs : List.of(usage.types, usage.specializes, usage.redefines, usage.references)) {
			for (Ref ref : refs) {
				if (ref.target != null && !ref.target.isLibrary) found.addAll(resolver.closure(ref.target));
			}
		}
		found.remove(usage);
		return found;
	}

	private static boolean isAttribute(Element e) {
		return e.metaclass.equals("AttributeUsage") && e.role == null && e.name != null
				&& !e.visibility.equals("private");
	}

	private static Element ownSubject(Element usage) {
		return usage.children.stream().filter(c -> "subject".equals(c.role)).findFirst().orElse(null);
	}

	private static Element redefinition(Resolver resolver, Element usage, Element feature) {
		return usage.children.stream().filter(c -> c.isFeature() && c.role == null && c != feature
				&& resolver.redefinesOrIs(c, feature)).findFirst().orElse(null);
	}

	/* ---- what the form says of an item ---- */

	static Map<String, Object> json(Resolver resolver, Item item, boolean writable) {
		Element f = item.feature();
		boolean condition = item.isCondition();
		Map<String, Object> out = Json.object("id", f.id, "label", label(resolver, item), "from",
				f.owner.name == null ? "" : f.owner.name, "field", FIELD + f.id, "editable", writable && !condition,
				"value", condition ? condition(f) : value(resolver, item));
		if (!condition) out.put("expects", expects(resolver, item));
		return out;
	}

	private static String label(Resolver resolver, Item item) {
		Element f = item.feature();
		if (item.isCondition()) return f.role + ": " + condition(f);
		Ref type = type(resolver, f);
		if (type == null) return f.name;
		// A subject is named as written, an attribute by the plain name of its type.
		String name = item.isSubject() || type.target == null ? type.text : type.target.name;
		return f.name + " : " + name;
	}

	private static String condition(Element f) {
		if (f.expression != null) return ImportFields.expression(f, f.expression);
		return !f.references.isEmpty() ? f.references.get(0).text : f.name == null ? "" : f.name;
	}

	/** The value it has in this usage, else the one stated further up. */
	private static String value(Resolver resolver, Item item) {
		if (item.own() != null && item.own().value != null) return item.own().value.text;
		for (Element f : lineage(resolver, item.feature())) {
			if (f.value != null) return f.value.text;
		}
		return "";
	}

	private static String expects(Resolver resolver, Item item) {
		if (item.isSubject()) return "feature";
		Ref type = type(resolver, item.feature());
		return type != null && type.simpleName().equals("Boolean") ? "boolean" : "any";
	}

	/** The first type stated by the feature or by what it redefines. */
	static Ref type(Resolver resolver, Element feature) {
		for (Element f : lineage(resolver, feature)) {
			if (!f.types.isEmpty()) return f.types.get(0);
		}
		return null;
	}

	/** The feature and what it redefines, nearest first. */
	private static List<Element> lineage(Resolver resolver, Element feature) {
		List<Element> found = new ArrayList<>(List.of(feature));
		for (int i = 0; i < found.size() && i < 40; i++) {
			for (Element next : resolver.redefinedFeatures(found.get(i))) {
				if (!next.isLibrary && !found.contains(next)) found.add(next);
			}
		}
		return found;
	}
}
