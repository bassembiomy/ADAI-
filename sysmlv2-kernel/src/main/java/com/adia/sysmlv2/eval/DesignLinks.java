package com.adia.sysmlv2.eval;

import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.model.Annotations;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.resolve.Resolver;
import com.adia.sysmlv2.resolve.Workspace;

/**
 * The attributes whose value a design tool gives. In a workspace that is evaluated, each of them, and
 * each redefinition of one, is given a value of its own that stands for the tool's: the attribute then
 * behaves exactly as if that value had been written there, by every route a value is read, and whatever
 * the model had written is gone. So a linked attribute has one source, and reading it can be seen.
 */
public final class DesignLinks {
	/** A part's {@code DesignSource}; a source without tool name or uri is incomplete. */
	public record Source(Element part, String toolName, String uri, String configuration) {
		public boolean isComplete() {
			return !toolName.isEmpty() && !uri.isEmpty();
		}
	}

	/** One {@code DesignValue} and the attribute it stands on. */
	public record Link(Element feature, String name, boolean toDesign, String unit, Element annotation) {
		public String id() {
			return feature.id;
		}
	}

	/** What the tool reported for one link: a number with an optional unit, or the reason it gave none. */
	public record Input(Number value, String unit, String error) {
	}

	/** What stands in for the value of one declaration. */
	record Use(Link link, Element declaration) {
	}

	private final Resolver resolver;
	private final Map<Element, Source> sources = new LinkedHashMap<>();
	private final Map<Element, Link> links = new LinkedHashMap<>();
	private final Map<String, Link> byId = new LinkedHashMap<>();
	/** Inherited features that a linked attribute of the same name hides without redefining them. */
	private final Map<Element, List<Element>> hidden = new IdentityHashMap<>();
	/** Linked attributes for which the model also states a value, which is not used. */
	private final List<Element> typed = new ArrayList<>();
	/** The values the model itself states for substituted declarations. */
	private final Map<Element, Element.FeatureValue> written = new IdentityHashMap<>();
	private Map<String, Input> inputs = Map.of();

	/** The links of a workspace; asking for them puts them into effect. */
	public static DesignLinks of(Workspace workspace) {
		return workspace.derived(DesignLinks.class, DesignLinks::new);
	}

	/** True if the model may link an attribute, without building anything. */
	public static boolean isUsed(Workspace workspace) {
		Element source = workspace.resolver.find("ADIA::DesignSource");
		Element value = workspace.resolver.find("ADIA::DesignValue");
		return workspace.elements.stream().anyMatch(e -> isMetadata(e) && !e.types.isEmpty()
				&& (is(workspace.resolver, e, source, "DesignSource") || is(workspace.resolver, e, value, "DesignValue")));
	}

	private DesignLinks(Workspace workspace) {
		this.resolver = workspace.resolver;
		Element sourceType = resolver.find("ADIA::DesignSource");
		Element valueType = resolver.find("ADIA::DesignValue");
		List<Element> values = new ArrayList<>();
		for (Element e : workspace.elements) {
			if (!isMetadata(e) || e.types.isEmpty()) continue;
			if (is(resolver, e, sourceType, "DesignSource")) {
				Map<String, Object> written = Annotations.of(e);
				for (Element part : annotated(e)) {
					sources.put(part, new Source(part, text(written.get("toolName")), text(written.get("uri")),
							written.get("configuration") == null ? null : written.get("configuration").toString()));
				}
			} else if (is(resolver, e, valueType, "DesignValue")) {
				values.add(e);
			}
		}
		for (Element e : values) {
			Map<String, Object> written = Annotations.of(e);
			for (Element feature : annotated(e)) {
				if (!feature.isFeature() || feature.isDefinition()) continue;
				String unit = text(written.get("unit"));
				Link link = new Link(feature, text(written.get("name")), "toDesign".equals(written.get("direction")),
						unit.isEmpty() ? null : unit, e);
				// Where one attribute is annotated twice, taking a value from the design wins.
				links.merge(feature, link, (a, b) -> a.toDesign ? b : a);
			}
		}
		links.values().forEach(link -> byId.put(link.id(), link));
		if (links.values().stream().anyMatch(link -> !link.toDesign)) substitute(workspace);
	}

	private static boolean isMetadata(Element e) {
		return e.metaclass.equals("MetadataUsage") || e.metaclass.equals("MetadataFeature");
	}

	private static boolean is(Resolver resolver, Element metadata, Element type, String name) {
		Element written = metadata.types.get(0).target;
		// An unresolved name may be a missing import: what was meant to be linked stays linked.
		return written == null ? metadata.types.get(0).simpleName().equals(name)
				: type != null && resolver.conforms(written, type);
	}

	private static List<Element> annotated(Element metadata) {
		if (metadata.otherRefs.isEmpty()) return metadata.owner == null ? List.of() : List.of(metadata.owner);
		return metadata.otherRefs.stream().map(ref -> ref.target).filter(target -> target != null && !target.isLibrary)
				.toList();
	}

	private static String text(Object value) {
		return value == null ? "" : value.toString();
	}

	private void substitute(Workspace workspace) {
		Map<Element, Use> uses = new LinkedHashMap<>();
		for (Element e : workspace.elements) {
			if (!isAttribute(e)) continue;
			Link link = linkOf(e);
			if (link != null && !link.toDesign) uses.put(e, new Use(link, e));
		}
		uses.forEach((element, use) -> {
			if (element.value != null) typed.add(element);
			written.put(element, element.value);
			Element.FeatureValue value = new Element.FeatureValue();
			value.kind = "=";
			value.expr = new Expr(Expr.Kind.MEASURED, element.start);
			value.expr.value = use;
			value.expr.end = element.start;
			element.value = value;
			hide(element);
		});
	}

	/** Takes the links out of effect again: the workspace says what the text says. */
	public void restore(Workspace workspace) {
		written.forEach((element, value) -> element.value = value);
		written.clear();
		workspace.forgetDerived();
	}

	/** What a design value can stand on. */
	public static boolean isAttribute(Element e) {
		return e.metaclass.equals("AttributeUsage") || e.metaclass.equals("ReferenceUsage")
				|| e.metaclass.equals("Feature");
	}

	public List<Element> typed() {
		return typed;
	}

	/** The link that applies to a declaration: its own, else that of the nearest one it redefines. */
	private Link linkOf(Element declaration) {
		List<Element> level = List.of(declaration);
		Set<Element> seen = Collections.newSetFromMap(new IdentityHashMap<>());
		while (!level.isEmpty()) {
			Link found = null;
			List<Element> next = new ArrayList<>();
			for (Element e : level) {
				if (!seen.add(e)) continue;
				Link link = links.get(e);
				if (link != null) found = found == null || found.toDesign ? link : found;
				else next.addAll(resolver.redefinedFeatures(e));
			}
			if (found != null) return found;
			level = next;
		}
		return null;
	}

	private void hide(Element declaration) {
		if (declaration.name == null || declaration.owner == null || !resolver.redefinedFeatures(declaration).isEmpty()) {
			return;
		}
		for (Element inherited : resolver.inheritedNamed(declaration.owner, declaration.name)) {
			if (inherited != declaration && inherited.isFeature()) {
				hidden.computeIfAbsent(inherited, k -> new ArrayList<>(1)).add(declaration);
			}
		}
	}

	/** Why the inherited feature says nothing within an element, or null. */
	String hides(Element feature, Element within) {
		if (hidden.isEmpty()) return null;
		for (Map.Entry<Element, List<Element>> entry : hidden.entrySet()) {
			if (!resolver.redefinesOrIs(feature, entry.getKey())) continue;
			for (Element linked : entry.getValue()) {
				if (resolver.conforms(within, linked.owner)) {
					return "'" + feature.name + "' is hidden by a second '" + linked.name
							+ "' that is linked to the design; redefine it with ':>>'";
				}
			}
		}
		return null;
	}

	/** The sources that apply to an element: the most specific ones among it and its generals. */
	private List<Element> sourcesOf(Element element) {
		List<Element> found = resolver.closure(element).stream().filter(sources::containsKey).toList();
		return found.size() < 2 ? found : found.stream().filter(general -> found.stream()
				.noneMatch(other -> other != general && resolver.conforms(other, general))).toList();
	}

	/** Why the link gives no value in an occurrence of the element, or null. */
	String problem(Link link, Element within) {
		if (link.name.isEmpty()) return "the design link of '" + link.feature.name + "' does not say what it is called there";
		List<Element> declared = link.feature.owner == null ? List.of() : sourcesOf(link.feature.owner);
		if (declared.isEmpty()) return "'" + link.feature.name + "' is linked to the design, but no design is stated for it";
		if (declared.stream().noneMatch(part -> sources.get(part).isComplete())) {
			return "the design of '" + declared.get(0).name + "' has no tool name or uri";
		}
		// A part with a design of its own does not take values from the design its type names.
		List<Element> here = sourcesOf(within);
		if (!here.isEmpty() && Collections.disjoint(here, declared)) {
			return "'" + within.name + "' has a design of its own; redefine '" + link.feature.name
					+ "' there with @DesignValue";
		}
		return null;
	}

	/** The design that the attribute of a link belongs to, or null. */
	public Source sourceOf(Link link) {
		List<Element> declared = link.feature.owner == null ? List.of() : sourcesOf(link.feature.owner);
		return declared.isEmpty() ? null : sources.get(declared.get(0));
	}

	public Map<Element, Source> sources() {
		return sources;
	}

	public Map<Element, Link> links() {
		return links;
	}

	public boolean has(String featureId) {
		Link link = byId.get(featureId);
		return link != null && sourceOf(link) != null;
	}

	/** The values the tools reported, by feature id. */
	public void give(Map<String, Input> values) {
		inputs = values;
	}

	Input input(Link link) {
		return inputs.get(link.id());
	}
}
