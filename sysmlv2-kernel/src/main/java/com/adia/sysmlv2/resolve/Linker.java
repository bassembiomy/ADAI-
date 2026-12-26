package com.adia.sysmlv2.resolve;

import java.util.List;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;

/** Resolves every written reference of a tree and reports the ones that name nothing. */
public final class Linker {
	private final Resolver resolver;
	private final List<Diagnostic> diagnostics;

	public Linker(Resolver resolver, List<Diagnostic> diagnostics) {
		this.resolver = resolver;
		this.diagnostics = diagnostics;
	}

	public void link(Element root) {
		Elements.walk(root, true, this::element);
	}

	private void element(Element e) {
		if (e.target != null) check(resolver.resolve(e.target, e.owner, e), e.target, e);
		for (Ref ref : e.types) check(resolver.resolve(ref, e.owner, e), ref, e);
		// A definition naming itself is found, so that the cycle is what gets reported.
		for (Ref ref : e.specializes) check(resolver.resolve(ref, e.owner, e.isDefinition() ? null : e), ref, e);
		for (Ref ref : e.references) check(resolver.resolve(ref, Resolver.referenceScope(e), e), ref, e);
		for (Ref ref : e.chains) check(resolver.resolve(ref, e.owner, e), ref, e);
		// 'inverse of x' and the like may legitimately name the declaring feature itself.
		for (Ref ref : e.otherRefs) check(resolver.resolve(ref, e.owner, null), ref, e);
		for (Ref ref : e.redefines) redefinition(ref, e);
		for (Element.End end : e.ends) {
			if (end.ref != null && !e.references.contains(end.ref)) {
				Element found = end.role.equals("by") ? resolver.resolveSubject(end.ref, e)
						: resolver.resolve(end.ref, e.owner, e);
				check(found, end.ref, e);
			}
		}
		expressions(e);
	}

	private void redefinition(Ref ref, Element feature) {
		if (resolver.resolveRedefinition(ref, feature) != null) return;
		boolean elsewhere = existsInSiblingScope(feature, ref.simpleName());
		diagnostics.add(Diagnostic.error(elsewhere ? "REDEFINITION" : "UNRESOLVED",
				elsewhere ? "'" + ref.text + "' is not an inherited feature, so it cannot be redefined"
						: "cannot resolve '" + ref.text + "'",
				feature.file, ref.start(), ref.end(), feature));
	}

	/** Distinguishes redefining a feature of an unrelated type from a misspelled name. */
	private static boolean existsInSiblingScope(Element feature, String name) {
		for (Element scope = feature.owner; scope != null; scope = scope.owner) {
			for (Element sibling : scope.children) {
				List<Element> members = sibling.index.get(name);
				if (sibling != feature.owner && members != null) return true;
			}
		}
		return false;
	}

	private void check(Element found, Ref ref, Element context) {
		if (found != null) return;
		diagnostics.add(Diagnostic.error("UNRESOLVED", "cannot resolve '" + ref.text + "'", context.file, ref.start(),
				ref.end(), context));
	}

	private void expressions(Element e) {
		Elements.forEachExpression(e, x -> {
			boolean isBound = e.multiplicity != null && (x == e.multiplicity.lower || x == e.multiplicity.upper);
			if (isBound) expression(x, e.owner, e);
			else expression(x, e, e);
		});
	}

	/** Links a free-standing expression read in {@code scope}. */
	public void expression(Expr x, Element scope) {
		attachBodies(x, scope);
		expression(x, scope, scope);
	}

	/** Expression bodies of a free-standing expression are members of nothing until attached here. */
	private void attachBodies(Expr x, Element scope) {
		if (x.body != null) {
			x.body.owner = scope;
			Elements.prepare(x.body, false);
			link(x.body);
		}
		x.args.forEach(arg -> attachBodies(arg, scope));
	}

	private void expression(Expr x, Element scope, Element context) {
		if (x.kind == Expr.Kind.BODY) {
			// The body's own members are linked by the tree walk; only its result is left.
			return;
		}
		if (x.kind == Expr.Kind.CHAIN) {
			expression(x.args.get(0), scope, context);
			Element type = typeOf(x.args.get(0), 0);
			if (type != null) check(resolver.resolveMember(x.ref, type), x.ref, context);
			return;
		}
		if (x.kind == Expr.Kind.ARROW && ".".equals(x.op)) {
			expression(x.args.get(0), scope, context);
			Element type = typeOf(x.args.get(0), 0);
			if (type != null) check(resolver.resolveMember(x.ref, type), x.ref, context);
			for (int i = 1; i < x.args.size(); i++) expression(x.args.get(i), scope, context);
			return;
		}
		if (x.ref != null) check(resolver.resolve(x.ref, scope, scope == context ? null : context), x.ref, context);
		if (x.argRefs != null && x.ref != null && x.ref.target != null) {
			for (Ref name : x.argRefs) {
				if (name != null) check(resolver.resolveMember(name, x.ref.target), name, context);
			}
		}
		for (Expr arg : x.args) expression(arg, scope, context);
	}

	/** The namespace in which a feature selected from this expression is found, if it can be told. */
	private Element typeOf(Expr x, int level) {
		if (level > 30) return null;
		return switch (x.kind) {
			case NAME, CHAIN, NEW -> x.ref.target;
			case CLASSIFY -> x.op.equals("as") || x.op.equals("meta") ? x.ref.target : null;
			case INDEX, QUANTITY, SELECT -> typeOf(x.args.get(0), level + 1);
			case INVOKE -> resultOf(x.ref.target);
			case ARROW -> x.ref.target == null ? null : resultOf(x.ref.target);
			default -> null;
		};
	}

	private Element resultOf(Element function) {
		if (function == null) return null;
		for (Element child : function.children) {
			if ("return".equals(child.role)) return child;
		}
		for (Element general : resolver.generals(function)) {
			for (Element child : general.children) {
				if ("return".equals(child.role)) return child;
			}
		}
		return null;
	}
}
