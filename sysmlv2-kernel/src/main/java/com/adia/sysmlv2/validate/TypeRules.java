package com.adia.sysmlv2.validate;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.HashSet;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.resolve.Workspace;

/** Kinds of types, conjugation, specialization cycles and redefinition of inherited features. */
final class TypeRules extends Rules {
	TypeRules(Workspace workspace) {
		super(workspace);
	}

	void run() {
		for (Element e : workspace.elements) {
			types(e);
			cycle(e);
			relationships(e);
			redefinitions(e);
		}
	}

	private void types(Element e) {
		Set<String> allowed = AllowedTypes.of(e.metaclass);
		boolean satisfied = false;
		for (Ref ref : e.types) {
			Element type = ref.target;
			if (type == null) continue;
			if (ref.conjugated && !type.metaclass.equals("PortDefinition")) {
				error("CONJUGATION", "only a port definition can be conjugated", e, ref);
			}
			if (!type.isDefinition()) {
				error("TYPE_KIND", "'" + ref.text + "' is not a type", e, ref);
			} else if (allowed != null && allowed.contains(type.metaclass)) {
				satisfied = true;
			}
		}
		boolean typed = e.types.stream().anyMatch(r -> r.target != null && r.target.isDefinition());
		if (allowed != null && typed && !satisfied) {
			Ref ref = e.types.get(0);
			error("TYPE_KIND", e.metaclass + " cannot be typed by " + (ref.target == null ? ref.text
					: ref.target.metaclass + " '" + ref.text + "'"), e, ref);
		}
	}

	/** Features subset and reference features; definitions specialize definitions. */
	private void relationships(Element e) {
		for (Ref ref : e.specializes) {
			Element general = ref.target;
			if (general == null) continue;
			if (e.isDefinition() ? !general.isDefinition() : !general.isFeature()) {
				error("TYPE_KIND", "'" + ref.text + "' is a " + general.metaclass + " and cannot be specialized here", e,
						ref);
			}
		}
		for (Ref ref : e.references) {
			if (ref.target != null && !ref.target.isFeature()) {
				error("TYPE_KIND", "'" + ref.text + "' is not a usage and cannot be referenced", e, ref);
			}
		}
	}

	private void cycle(Element e) {
		if (!e.isDefinition() || e.specializes.isEmpty()) return;
		Deque<Element> pending = new ArrayDeque<>();
		Set<Element> seen = new HashSet<>();
		pending.push(e);
		while (!pending.isEmpty()) {
			for (Ref ref : pending.pop().specializes) {
				if (ref.target == e) {
					error("CYCLIC_SPECIALIZATION", label(e) + " specializes itself", e);
					return;
				}
				if (ref.target != null && !ref.target.isLibrary && seen.add(ref.target)) pending.push(ref.target);
			}
		}
	}

	private void redefinitions(Element e) {
		Element owner = e.owner;
		if (owner == null || owner.isNamespaceOnly()) return;
		for (Ref ref : e.redefines) {
			Element redefined = ref.target;
			if (redefined == null || redefined.owner == null || redefined.owner.isNamespaceOnly()) continue;
			boolean inherited = workspace.resolver.generals(owner).stream()
					.anyMatch(general -> workspace.resolver.conforms(general, redefined.owner));
			if (redefined.value != null && redefined.value.kind.equals("=") && e.value != null) {
				warning("VALUE_OVERRIDE", "'" + label(e) + "' gives another value to '" + redefined.qualifiedName
						+ "', whose value is fixed with '='; only a 'default' can be overridden", e, ref);
			}
			if (!inherited) {
				error("REDEFINITION", "'" + ref.text + "' is not an inherited feature, so it cannot be redefined", e, ref);
			}
		}
	}
}
