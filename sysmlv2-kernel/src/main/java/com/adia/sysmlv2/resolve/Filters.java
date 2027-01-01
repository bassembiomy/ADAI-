package com.adia.sysmlv2.resolve;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;

/** Element filter conditions over metadata: '@M', metaclass tests and boolean combinations. */
final class Filters {
	private Filters() {
	}

	/** Returns null when the condition is of a form that cannot be decided here. */
	static Boolean test(Resolver resolver, Expr condition, Element scope, Element candidate) {
		if (condition == null) return null;
		if (condition.kind == Expr.Kind.CLASSIFY && condition.args.isEmpty() && condition.op.startsWith("@")) {
			return annotated(resolver, condition, scope, candidate);
		}
		if (condition.kind == Expr.Kind.UNARY && "not".equals(condition.op)) {
			Boolean inner = test(resolver, condition.args.get(0), scope, candidate);
			return inner == null ? null : !inner;
		}
		if (condition.kind != Expr.Kind.BINARY) return null;
		Boolean left = test(resolver, condition.args.get(0), scope, candidate);
		Boolean right = test(resolver, condition.args.get(1), scope, candidate);
		// Kleene logic: one side may settle the result although the other cannot be decided.
		return switch (condition.op) {
			case "and", "&" -> combined(left, right, false);
			case "or", "|" -> combined(left, right, true);
			default -> null;
		};
	}

	private static Boolean combined(Boolean left, Boolean right, boolean settling) {
		Boolean value = settling;
		if (value.equals(left) || value.equals(right)) return value;
		return left == null || right == null ? null : !settling;
	}

	private static Boolean annotated(Resolver resolver, Expr condition, Element scope, Element candidate) {
		Element type = resolver.resolve(condition.ref, scope.owner, scope);
		if (type == null) return null;
		// Types of the reflective SysML model stand for metaclasses.
		if (isMetaclass(type)) {
			// The metamodel's package re-exports KerML, so every metaclass is found there.
			Element actual = resolver.find("SysML::Systems::" + candidate.metaclass);
			return actual == null ? candidate.metaclass.equals(type.name) : resolver.conforms(actual, type);
		}
		for (Element child : candidate.children) {
			// An owned annotation; a metadata definition or one 'about' others says nothing of the owner.
			boolean annotation = child.metaclass.equals("MetadataUsage") || child.metaclass.equals("MetadataFeature");
			if (!annotation || !child.about.isEmpty()) continue;
			if (isOf(resolver, child, type)) return true;
		}
		return resolver.annotationsAbout(candidate).stream().anyMatch(e -> isOf(resolver, e, type));
	}

	private static boolean isOf(Resolver resolver, Element annotation, Element type) {
		return resolver.generals(annotation).stream().anyMatch(applied -> resolver.conforms(applied, type));
	}

	/** True for a metadata definition or metaclass of the SysML or KerML library packages. */
	private static boolean isMetaclass(Element type) {
		if (!type.isLibrary) return false;
		Element top = type;
		while (top.owner != null && top.owner.owner != null) top = top.owner;
		return "SysML".equals(top.name) || "KerML".equals(top.name);
	}
}
