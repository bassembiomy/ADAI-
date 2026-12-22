package com.adia.sysmlv2.eval;

import java.util.ArrayList;
import java.util.Collection;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;

/**
 * The occurrences a written name stands for. A path keeps every step, so that what each step's
 * context states still applies, and a member of a part definition stands for that member in every
 * use of the definition. A value that cannot be computed is an {@link Undetermined} entry.
 */
final class Occurrences {
	private static final int MAX_DEPTH = 20;
	private static final int MAX_OCCURRENCES = 200;

	private final Evaluator evaluator;
	private final Collection<Element> elements;
	private final Map<Element, List<Element>> uses = new IdentityHashMap<>();

	Occurrences(Evaluator evaluator, Collection<Element> elements) {
		this.evaluator = evaluator;
		this.elements = elements;
	}

	/** A part, item, port or other occurrence, whose features are read through it. */
	static boolean isOccurrence(Element e) {
		return switch (kind(e)) {
			case "Part", "Item", "Occurrence", "Port" -> true;
			default -> false;
		};
	}

	/** Anything a requirement can be about, and so what a model may use a definition of. */
	static boolean isDesign(Element e) {
		return isOccurrence(e) || switch (kind(e)) {
			case "Attribute", "Connection", "Interface", "Allocation", "Action", "State" -> true;
			default -> false;
		};
	}

	private static String kind(Element e) {
		return e.metaclass.replaceFirst("(Definition|Usage)$", "");
	}

	/** True if the element is, or is within, a definition that the model uses. */
	boolean isUsedDefinitionContent(Element element) {
		for (Element e = element; e != null && !e.isNamespaceOnly(); e = e.owner) {
			if (e.isDefinition() && isDesign(e) && !uses(e).isEmpty()) return true;
		}
		return false;
	}

	/** Every occurrence of an element: one, or one for each use of the definitions around it. */
	List<Object> of(Element element) {
		List<Object> result = new ArrayList<>();
		collect(element, 0, result);
		return result;
	}

	/** The occurrence definitions a feature is typed by, inherited typings included. */
	List<Element> typesOf(Element feature) {
		List<Element> result = new ArrayList<>();
		List<Element> pending = new ArrayList<>(List.of(feature));
		for (int i = 0; i < pending.size() && i < 100; i++) {
			Element next = pending.get(i);
			if (next.isLibrary || next.isDefinition()) continue;
			for (Ref ref : next.types) {
				if (ref.target != null && !ref.target.isLibrary && isDesign(ref.target)) result.add(ref.target);
			}
			pending.addAll(evaluator.resolver.generals(next));
		}
		return result;
	}

	/** Every occurrence of every use of the types; empty if the model uses them nowhere. */
	List<Object> ofUses(List<Element> types) {
		List<Object> result = new ArrayList<>();
		if (types.isEmpty()) return result;
		for (Element use : uses(types.get(0))) {
			if (types.stream().allMatch(type -> evaluator.resolver.conforms(use, type))) result.addAll(of(use));
		}
		return result;
	}

	boolean hasUses(List<Element> types) {
		return !types.isEmpty() && uses(types.get(0)).stream()
				.anyMatch(use -> types.stream().allMatch(type -> evaluator.resolver.conforms(use, type)));
	}

	/** What a reference written in {@code writtenIn} stands for, following its first {@code steps} steps. */
	List<Object> of(Ref ref, Element writtenIn, int steps) {
		Element first = Evaluator.stepTarget(ref, 0);
		List<Object> current;
		Element context = first.isDefinition() || first.owner == null ? null : enclosing(writtenIn, first.owner);
		if (context == null) {
			current = of(first);
		} else {
			current = new ArrayList<>();
			for (Object outer : of(context)) add(current, () -> evaluator.member(outer, first));
		}
		int taken = 1;
		for (int i = Evaluator.stepEnd(ref, 0) + 1; i < ref.segments.size() && taken < steps; taken++) {
			Element next = Evaluator.stepTarget(ref, i);
			List<Object> selected = new ArrayList<>();
			for (Object value : current) add(selected, () -> evaluator.member(value, next));
			current = selected;
			i = Evaluator.stepEnd(ref, i) + 1;
		}
		return current;
	}

	static int steps(Ref ref) {
		int count = 0;
		for (int i = 0; i < ref.segments.size(); i = Evaluator.stepEnd(ref, i) + 1) count++;
		return count;
	}

	/** The element around {@code from} that has the features of {@code type}, or null. */
	private Element enclosing(Element from, Element type) {
		for (Element e = from; e != null && !e.isNamespaceOnly(); e = e.owner) {
			if (e == type || evaluator.resolver.conforms(e, type)) return e;
		}
		return null;
	}

	private void collect(Element element, int depth, List<Object> into) {
		if (depth > MAX_DEPTH || into.size() > MAX_OCCURRENCES) {
			into.add(new Undetermined("'" + element.name + "' occurs too often to judge every occurrence"));
		} else if (element.isNamespaceOnly() || element.owner == null) {
			into.add(evaluator.instance(element));
		} else if (element.isDefinition()) {
			List<Element> found = isDesign(element) ? uses(element) : List.of();
			if (found.isEmpty()) into.add(evaluator.instance(element));
			else found.forEach(use -> collect(use, depth + 1, into));
		} else if (memberOfMany(element) != null) {
			// One of several: it has to be any of them, in whatever context they stand.
			Ref ref = memberOfMany(element);
			into.addAll(of(ref, element.owner, steps(ref)));
		} else {
			List<Object> outer = new ArrayList<>();
			collect(element.owner, depth + 1, outer);
			for (Object context : outer) {
				add(into, () -> context instanceof Instance i && i.element.isNamespaceOnly()
						? evaluator.feature(element, i) : evaluator.member(context, element));
			}
		}
	}

	/** The reference by which an element without content of its own picks from a many-valued feature. */
	static Ref memberOfMany(Element element) {
		if (element.value != null || element.children.stream().anyMatch(Element::isFeature)) return null;
		for (List<Ref> refs : List.of(element.specializes, element.references)) {
			for (Ref ref : refs) {
				if (ref.target != null && !ref.target.isLibrary && ref.target.isFeature()
						&& (!Bindings.single(ref.target) || ref.target.isAbstract)) return ref;
			}
		}
		return null;
	}

	private static void add(List<Object> into, Supplier<Object> value) {
		try {
			Object found = value.get();
			if (found instanceof List<?> list) into.addAll(list);
			else into.add(found);
		} catch (Undetermined e) {
			into.add(e);
		}
	}

	private List<Element> uses(Element definition) {
		List<Element> known = uses.get(definition);
		if (known != null) return known;
		uses.put(definition, List.of());
		List<Element> found = elements.stream()
				.filter(e -> e.isFeature() && isDesign(e) && e.role == null && !e.isAbstract && !e.isEnd
						&& e.direction == null && e.portionKind == null
						&& evaluator.resolver.conforms(e, definition))
				.toList();
		uses.put(definition, found);
		return found;
	}
}
