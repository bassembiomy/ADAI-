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
		if (left == null || right == null) return null;
		return switch (condition.op) {
			case "and", "&" -> left && right;
			case "or", "|" -> left || right;
			default -> null;
		};
	}

	private static Boolean annotated(Resolver resolver, Expr condition, Element scope, Element candidate) {
		Element type = resolver.resolve(condition.ref, scope.owner, scope);
		if (type == null) return null;
		// Types of the reflective SysML model stand for metaclasses.
		if (type.isLibrary && type.owner != null && "SysML".equals(type.owner.name)) {
			return candidate.metaclass.equals(type.name);
		}
		for (Element child : candidate.children) {
			if (!child.metaclass.startsWith("Metadata")) continue;
			for (Element applied : resolver.generals(child)) {
				if (resolver.conforms(applied, type)) return true;
			}
		}
		return false;
	}
}
