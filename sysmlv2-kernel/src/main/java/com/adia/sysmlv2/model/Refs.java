package com.adia.sysmlv2.model;

import java.util.List;
import java.util.function.BiConsumer;

/** Visits every written reference of a tree, each once, with the element that wrote it. */
public final class Refs {
	private Refs() {
	}

	public static void forEach(Element root, BiConsumer<Element, Ref> visit) {
		Elements.walk(root, true, e -> {
			if (e.target != null) visit.accept(e, e.target);
			for (List<Ref> refs : List.of(e.types, e.specializes, e.redefines, e.references, e.chains, e.otherRefs)) {
				for (Ref ref : refs) visit.accept(e, ref);
			}
			for (Element.End end : e.ends) {
				// An end that reuses the reference of a preceding 'first x;' is not written here.
				if (end.ref != null && !e.references.contains(end.ref) && end.ref.end() > e.start) {
					visit.accept(e, end.ref);
				}
			}
			Elements.forEachExpression(e, x -> expression(x, e, visit));
		});
	}

	private static void expression(Expr x, Element context, BiConsumer<Element, Ref> visit) {
		if (x.kind == Expr.Kind.BODY) return;
		if (x.ref != null) visit.accept(context, x.ref);
		if (x.argRefs != null) {
			for (Ref ref : x.argRefs) {
				if (ref != null) visit.accept(context, ref);
			}
		}
		for (Expr arg : x.args) expression(arg, context, visit);
	}
}
