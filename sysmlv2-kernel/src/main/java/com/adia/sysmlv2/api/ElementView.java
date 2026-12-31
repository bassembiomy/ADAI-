package com.adia.sysmlv2.api;

import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Docs;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.Repair;
import com.adia.sysmlv2.resolve.Resolver;
import com.adia.sysmlv2.resolve.ViewConditions;
import com.adia.sysmlv2.validate.Advice;

/** Converts model objects to the JSON shapes of the API. */
final class ElementView {
	/** Metadata applied from elsewhere through 'about', by annotated element. */
	private final Map<Element, List<Element>> annotations = new IdentityHashMap<>();

	/** Null where view conditions are not asked for. */
	private final Resolver resolver;

	ElementView(List<Element> all) {
		this(all, null);
	}

	ElementView(List<Element> all, Resolver resolver) {
		this.resolver = resolver;
		for (Element e : all) {
			if (!e.metaclass.equals("MetadataUsage") && !e.metaclass.equals("MetadataFeature")) continue;
			for (Ref about : e.otherRefs) {
				if (about.target != null) annotations.computeIfAbsent(about.target, k -> new ArrayList<>()).add(e);
			}
		}
	}

	Map<String, Object> element(Element e) {
		Map<String, Object> out = new LinkedHashMap<>();
		out.put("id", e.id);
		out.put("@type", e.metaclass);
		out.put("declaredName", e.declaredName);
		out.put("declaredShortName", e.declaredShortName);
		out.put("name", e.name);
		out.put("shortName", e.declaredShortName);
		out.put("qualifiedName", e.qualifiedName);
		out.put("ownerId", e.owner == null || e.owner.owner == null ? null : e.owner.id);
		out.put("childIds", e.children.stream().map(c -> c.id).toList());
		out.put("file", e.file.path);
		out.put("range", range(e.start, e.end));
		out.put("nameRange", range(e.nameStart, e.nameEnd));
		out.put("bodyRange", range(e.bodyStart, e.bodyEnd));
		flags(e, out);
		out.put("multiplicity", e.multiplicity == null ? null : e.multiplicity.text);
		out.put("role", e.role);
		out.put("types", refs(e.types));
		out.put("specializes", refs(e.specializes));
		out.put("redefines", refs(e.redefines));
		out.put("references", refs(e.references));
		out.put("value", e.value == null ? null : object("kind", e.value.kind, "text", e.value.text));
		if (e.value != null) out.put("valueKind", valueKind(e.value));
		out.put("expression", e.expression == null ? null : text(e, e.expression));
		out.put("doc", Docs.of(e));
		out.put("body", Docs.clean(e.body));
		if (e.isImport()) imported(e, out);
		else out.put("ends", e.ends.stream().map(end -> end(end)).toList());
		out.put("metadata", metadata(e));
		out.put("isLibrary", e.isLibrary);
		if (!e.crosses.isEmpty()) out.put("crosses", refs(e.crosses));
		if (!e.about.isEmpty()) out.put("about", refs(e.about));
		if (e.language != null) {
			out.put(e.metaclass.equals("TextualRepresentation") ? "language" : "locale", e.language);
		}
		if (resolver != null && e.metaclass.endsWith("Expose")) conditions(e, out);
		return out;
	}

	private void conditions(Element expose, Map<String, Object> out) {
		ViewConditions.Result result = ViewConditions.of(resolver, expose);
		if (!result.hidden().isEmpty()) out.put("hidden", result.hidden().stream().map(ElementView::id).toList());
		if (!result.undecided().isEmpty()) out.put("undecidedFilters", result.undecided());
	}

	/** '=', ':=', 'default', 'default =' or 'default :=', as written. */
	static String valueKind(Element.FeatureValue value) {
		if (!value.isDefault) return value.operator;
		return value.operator == null ? "default" : "default " + value.operator;
	}

	private static void imported(Element e, Map<String, Object> out) {
		out.put("ends", e.target == null ? List.of()
				: List.of(object("role", "target", "name", e.target.text, "targetId", id(e.target.target))));
		out.put("isRecursive", e.importRecursive);
		out.put("isNamespace", e.importNamespace);
		out.put("importAll", e.importAll);
	}

	static Map<String, Object> diagnostic(Diagnostic d) {
		int[] position = d.file().position(d.start());
		Map<String, Object> out = object("severity", d.severity(), "code", d.code(), "message", d.message(), "file",
				d.file().path);
		out.put("range", range(d.start(), d.end()));
		out.put("line", position[0]);
		out.put("column", position[1]);
		out.put("elementId", d.element() == null ? null : d.element().id);
		advise(out, d);
		if (!d.repairs().isEmpty()) out.put("repairs", d.repairs().stream().map(ElementView::repair).toList());
		return out;
	}

	private static Map<String, Object> repair(Repair repair) {
		return object("label", repair.label(), "edits", repair.edits().stream()
				.map(e -> object("file", e.file(), "start", e.start(), "end", e.end(), "text", e.text())).toList());
	}

	private static void advise(Map<String, Object> out, Diagnostic d) {
		Advice.Entry advice = Advice.of(d.code());
		if (advice == null) return;
		out.put("title", advice.title());
		out.put("category", advice.category());
		out.put("reason", advice.reason());
		out.put("fix", d.fix() != null ? d.fix() : advice.fix());
	}

	static Map<String, Object> object(Object... keysAndValues) {
		Map<String, Object> out = new LinkedHashMap<>();
		for (int i = 0; i < keysAndValues.length; i += 2) out.put((String) keysAndValues[i], keysAndValues[i + 1]);
		return out;
	}

	private static Map<String, Object> range(int start, int end) {
		return start < 0 ? null : object("start", start, "end", end);
	}

	private static void flags(Element e, Map<String, Object> out) {
		out.put("isAbstract", e.isAbstract);
		out.put("isVariation", e.isVariation);
		out.put("isReference", e.isReference);
		out.put("isComposite", isComposite(e));
		out.put("isEnd", e.isEnd);
		out.put("isDerived", e.isDerived);
		out.put("isConstant", e.isConstant);
		out.put("isIndividual", e.isIndividual);
		out.put("isOrdered", e.isOrdered);
		out.put("isNonunique", e.isNonunique);
		out.put("isNegated", e.isNegated);
		out.put("isParallel", e.isParallel);
		out.put("isStandard", e.isStandard);
		out.put("isMessage", e.isMessage);
		out.put("portionKind", e.portionKind);
		out.put("direction", e.direction);
		out.put("visibility", e.visibility);
	}

	/** Occurrence usages are composite unless written as referential; KerML says so explicitly. */
	private static boolean isComposite(Element e) {
		if (e.isComposite) return true;
		if (!e.metaclass.endsWith("Usage") || e.isReference || e.isEnd || e.direction != null) return false;
		boolean ownedByType = e.owner != null && !e.owner.isNamespaceOnly();
		return ownedByType && !e.metaclass.equals("ReferenceUsage") && !e.metaclass.equals("AttributeUsage");
	}

	private static List<Object> refs(List<Ref> refs) {
		List<Object> out = new ArrayList<>(refs.size());
		for (Ref ref : refs) {
			Map<String, Object> entry = object("name", ref.text, "targetId", id(ref.target));
			if (ref.conjugated) entry.put("conjugated", true);
			out.add(entry);
		}
		return out;
	}

	private static String id(Element e) {
		return e == null ? null : e.id;
	}

	private static String text(Element e, Expr x) {
		return e.file.text.substring(x.start, x.end);
	}

	private static Map<String, Object> end(Element.End end) {
		String name = end.name;
		Element target = end.element;
		if (end.ref != null) {
			target = end.ref.target;
			if (name == null) name = end.ref.text;
		} else if (name == null && end.element != null) {
			name = end.element.name;
		}
		Map<String, Object> out = object("role", end.role, "name", name, "targetId", id(target));
		if (end.text != null) out.put("text", end.text);
		if (end.multiplicity != null) out.put("multiplicity", end.multiplicity.text);
		return out;
	}

	private List<Object> metadata(Element e) {
		List<Object> out = new ArrayList<>();
		for (Element child : e.children) {
			boolean annotation = child.metaclass.equals("MetadataUsage") || child.metaclass.equals("MetadataFeature");
			if (annotation && child.otherRefs.isEmpty()) out.add(annotation(child));
		}
		for (Element applied : annotations.getOrDefault(e, List.of())) out.add(annotation(applied));
		return out;
	}

	private static Map<String, Object> annotation(Element usage) {
		Ref type = usage.types.isEmpty() ? null : usage.types.get(0);
		Map<String, Object> values = new LinkedHashMap<>();
		for (Element feature : usage.children) {
			if (feature.name != null && feature.value != null) values.put(feature.name, literal(feature));
		}
		return object("type", type == null ? null : type.simpleName(), "targetId",
				type == null ? null : id(type.target), "values", values);
	}

	private static Object literal(Element feature) {
		Expr x = feature.value.expr;
		if (x.kind == Expr.Kind.LITERAL && x.value != null) return x.value;
		if (x.kind == Expr.Kind.NAME) return x.ref.simpleName();
		if (x.kind == Expr.Kind.UNARY && "-".equals(x.op) && x.args.get(0).value instanceof Number n) {
			return n instanceof Long l ? (Object) (-l) : (Object) (-n.doubleValue());
		}
		return text(feature, x);
	}
}
