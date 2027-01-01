package com.adia.sysmlv2.form;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.library.Library;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.resolve.Resolver;

/** The quantities of the ISQ packages and their units in SI, read once from the standard library. */
public final class QuantityCatalogue {
	/** {@code plain} is the symbol as a name, {@code symbol} as it is written in '[SI::symbol]'. */
	record Unit(Element element, String plain, String symbol) {
	}

	record Entry(Element definition, List<String> features, List<Unit> units) {
	}

	private static final Map<Library, List<Entry>> KNOWN = new IdentityHashMap<>();

	private QuantityCatalogue() {
	}

	static synchronized List<Entry> of(Library library) {
		return KNOWN.computeIfAbsent(library, QuantityCatalogue::read);
	}

	/** Each quantity definition with its units, the common ones first. */
	public static Map<Element, List<Element>> unitsByDefinition(Library library) {
		Map<Element, List<Element>> out = new java.util.LinkedHashMap<>();
		of(library).forEach(entry -> out.put(entry.definition, entry.units.stream().map(Unit::element).toList()));
		return out;
	}

	public static List<Object> asJson(Library library) {
		List<Object> out = new ArrayList<>();
		for (Entry entry : of(library)) {
			out.add(Json.object("id", entry.definition.id, "name", entry.definition.name, "qualifiedName",
					entry.definition.qualifiedName, "features", entry.features, "units", entry.units.stream()
							.map(u -> Json.object("id", u.element.id, "symbol", u.symbol, "name", u.element.name))
							.toList()));
		}
		return out;
	}

	/** The quantity whose value the element holds: the nearest general that is one; null when it is none. */
	static Entry quantityOf(Library library, Resolver resolver, Element element) {
		Map<String, Entry> byId = new java.util.HashMap<>();
		of(library).forEach(entry -> byId.put(entry.definition.id, entry));
		List<Element> pending = new ArrayList<>(List.of(element));
		for (int i = 0; i < pending.size() && i < 60; i++) {
			Element at = pending.get(i);
			if (at.isLibrary && byId.containsKey(at.id)) return byId.get(at.id);
			for (Element general : resolver.generals(at)) {
				if (!pending.contains(general)) pending.add(general);
			}
		}
		return null;
	}

	private static List<Entry> read(Library library) {
		Resolver resolver = new Resolver(library.roots());
		Element unitType = resolver.find("MeasurementReferences::MeasurementUnit");
		List<Element> units = new ArrayList<>();
		List<Element> definitions = new ArrayList<>();
		Map<Element, List<String>> features = new IdentityHashMap<>();
		for (Element e : library.elements()) {
			Element owner = e.owner;
			if (e.name == null || owner == null || owner.name == null) continue;
			if (owner.name.equals("SI") && !e.isDefinition() && e.isFeature()) {
				units.add(e);
			} else if (owner.name.startsWith("ISQ")) {
				if (e.metaclass.equals("AttributeDefinition")) {
					if (e.name.endsWith("Value")) definitions.add(e);
				} else if (e.isFeature()) {
					Element type = typeOf(resolver, e, new HashSet<>());
					if (type != null) features.computeIfAbsent(type, k -> new ArrayList<>()).add(e.id);
				}
			}
		}
		Map<Element, List<Unit>> byType = new IdentityHashMap<>();
		List<Entry> out = new ArrayList<>();
		for (Element definition : definitions) {
			Element type = unitOf(resolver, definition, 0);
			if (type == null || unitType == null || type == unitType || !resolver.conforms(type, unitType)) continue;
			List<Unit> found = byType.computeIfAbsent(type, t -> units.stream()
					.filter(u -> resolver.conforms(u, t)).map(QuantityCatalogue::unit)
					.sorted(Comparator.comparingInt(QuantityCatalogue::rank)).toList());
			if (!found.isEmpty()) out.add(new Entry(definition, features.getOrDefault(definition, List.of()), found));
		}
		return out;
	}

	/** The type a feature states, or else the one of what it subsets. */
	private static Element typeOf(Resolver resolver, Element feature, Set<Element> seen) {
		if (!seen.add(feature)) return null;
		for (Element general : resolver.generals(feature)) {
			if (general.isDefinition() && !feature.types.isEmpty()) return general;
		}
		for (Element general : resolver.generals(feature)) {
			Element type = general.isDefinition() ? null : typeOf(resolver, general, seen);
			if (type != null) return type;
		}
		return null;
	}

	/** What types 'mRef' in the definition, or in the nearest of its generals that states one. */
	private static Element unitOf(Resolver resolver, Element definition, int level) {
		if (level > 8) return null;
		for (Element child : definition.children) {
			if (!"mRef".equals(child.name) || child.types.isEmpty()) continue;
			for (Element general : resolver.generals(child)) {
				if (general.isDefinition()) return general;
			}
		}
		for (Element general : resolver.generals(definition)) {
			Element found = unitOf(resolver, general, level + 1);
			if (found != null) return found;
		}
		return null;
	}

	private static Unit unit(Element e) {
		String plain = e.declaredShortName != null ? e.declaredShortName : e.name;
		return new Unit(e, plain, ChoicesScope.written(plain, e));
	}

	/** The common ones first, then plain ones, then those with superscripts. */
	private static int rank(Unit unit) {
		int common = ChoicesExpression.UNITS.indexOf(unit.plain);
		if (common >= 0) return common;
		boolean raised = unit.plain.chars().anyMatch(c -> "⁰¹²³⁴⁵⁶⁷⁸⁹⁻".indexOf(c) >= 0);
		return ChoicesExpression.UNITS.size() + (raised ? 1 : 0);
	}
}
