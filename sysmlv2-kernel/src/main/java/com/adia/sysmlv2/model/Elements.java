package com.adia.sysmlv2.model;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.function.Consumer;

/** Tree walking and the per-namespace name index. */
public final class Elements {
	private Elements() {
	}

	/** Visits the element and all owned elements, including expression bodies when asked. */
	public static void walk(Element root, boolean expressionBodies, Consumer<Element> visit) {
		visit.accept(root);
		for (Element child : root.children) walk(child, expressionBodies, visit);
		if (expressionBodies) {
			forEachExpression(root, e -> bodies(e, body -> walk(body, true, visit)));
		}
	}

	public static void forEachExpression(Element e, Consumer<Expr> visit) {
		if (e.expression != null) visit.accept(e.expression);
		if (e.value != null) visit.accept(e.value.expr);
		for (Expr x : e.extraExpressions) visit.accept(x);
		for (Element.End end : e.ends) {
			// A guard is stored both as an end and as the element's expression; visit it once.
			if (end.expr != null && end.expr != e.expression) visit.accept(end.expr);
		}
		if (e.multiplicity != null) {
			if (e.multiplicity.lower != null) visit.accept(e.multiplicity.lower);
			visit.accept(e.multiplicity.upper);
		}
	}

	private static void bodies(Expr expr, Consumer<Element> visit) {
		if (expr.body != null) visit.accept(expr.body);
		for (Expr arg : expr.args) bodies(arg, visit);
	}

	/** Attaches expression bodies to their element, computes effective names and name indexes. */
	public static void prepare(Element root, boolean library) {
		walk(root, false, e -> {
			e.isLibrary = library;
			e.name = effectiveName(e);
			forEachExpression(e, x -> bodies(x, body -> {
				body.owner = e;
				prepare(body, library);
			}));
		});
		walk(root, false, Elements::index);
	}

	private static String effectiveName(Element e) {
		if (e.declaredName != null) return e.declaredName;
		if (e.metaclass.equals("MetadataUsage") || e.metaclass.equals("MetadataFeature")) return null;
		if (e.declaredShortName != null) return null;
		if (!e.redefines.isEmpty()) return e.redefines.get(0).simpleName();
		if (!e.references.isEmpty()) return e.references.get(0).simpleName();
		// An unnamed return parameter redefines Evaluation::result and takes its name.
		return "return".equals(e.role) ? "result" : null;
	}

	private static void index(Element ns) {
		ns.index = new HashMap<>(Math.max(2, ns.children.size() * 2));
		ns.imports = new ArrayList<>(0);
		for (Element child : ns.children) {
			if (child.isImport()) ns.imports.add(child);
			if (child.declaredName != null) enter(ns, child.declaredName, child);
			if (child.declaredShortName != null) enter(ns, child.declaredShortName, child);
		}
		for (Element child : ns.children) {
			if (child.declaredName == null && child.name != null) enter(ns, child.name, child);
		}
	}

	private static void enter(Element ns, String name, Element child) {
		ns.index.computeIfAbsent(name, k -> new ArrayList<>(1)).add(child);
	}
}
