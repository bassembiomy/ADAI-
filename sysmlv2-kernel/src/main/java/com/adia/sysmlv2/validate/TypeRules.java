package com.adia.sysmlv2.validate;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.stream.Collectors;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.resolve.Resolver;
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
			inheritedTwice(e);
			oldName(e);
		}
	}

	/**
	 * Warns where an element first inherits two different members of one name and declares none of
	 * that name itself; further specializations of it have the same two and are not warned again.
	 */
	private void inheritedTwice(Element e) {
		Resolver resolver = workspace.resolver;
		List<Element> generals = resolver.generals(e).stream().filter(g -> !g.isLibrary).toList();
		if (generals.size() < 2 || e.isNamespaceOnly()) return;
		Set<String> own = new HashSet<>();
		e.children.forEach(child -> own.add(child.name));
		renamedBeside(e, generals);
		Set<String> names = new LinkedHashSet<>();
		for (Element type : resolver.closure(e)) {
			for (Element child : type.children) {
				if (type != e && child.name != null && child.isFeature() && !own.contains(child.name)) names.add(child.name);
			}
		}
		for (String name : names) {
			// One the element redefines, under this name or another, is settled.
			List<Element> members = resolver.inheritedNamed(e, name).stream()
					.filter(m -> e.children.stream().noneMatch(c -> c.isFeature() && resolver.redefinesOrIs(c, m))).toList();
			if (members.size() < 2 || generals.stream().anyMatch(g -> resolver.closure(g).containsAll(
					members.stream().map(m -> m.owner).toList()))) continue;
			String parents = members.stream().map(m -> "'" + (m.owner.name != null ? m.owner.name : m.owner.metaclass)
					+ "'").distinct().collect(Collectors.joining(" and "));
			warning("INHERITED_TWICE", "'" + name + "' is inherited from " + parents + "; redefine them in "
					+ label(e) + " to settle which applies", e);
		}
	}

	/** Warns where an element inherits a feature both under its old name and under the one that renamed it. */
	private void renamedBeside(Element e, List<Element> generals) {
		Resolver resolver = workspace.resolver;
		List<Element> inherited = resolver.unredefined(resolver.closure(e).stream().filter(type -> type != e)
				.flatMap(type -> type.children.stream()).filter(c -> c.isFeature() && c.name != null).toList());
		for (Element older : inherited) {
			for (Element origin : resolver.origins(older)) {
				if (origin == older || !older.name.equals(origin.name) || !Resolver.single(List.of(origin))) continue;
				for (Element newer : inherited) {
					List<Element> owners = List.of(older.owner, newer.owner);
					if (renames(newer, origin)
							&& e.children.stream().noneMatch(c -> c.isFeature() && resolver.redefinesOrIs(c, newer))
							&& generals.stream().noneMatch(g -> resolver.closure(g).containsAll(owners))) {
						warning("RENAMED", renamed(older, newer), e);
					}
				}
			}
		}
	}

	/** Warns where a feature is redefined by a name that an inherited redefinition has replaced. */
	private void oldName(Element e) {
		if (!e.isFeature() || e.redefines.isEmpty()) return;
		for (Ref ref : e.redefines) {
			for (Element other : workspace.resolver.redefinedFeatures(e)) {
				if (ref.target != null && renames(other, ref.target) && !other.name.equals(e.name)) {
					warning("RENAMED", renamed(ref.target, other), e, ref);
				}
			}
		}
	}

	private boolean renames(Element newer, Element older) {
		return newer != older && newer.name != null && older.name != null && !newer.name.equals(older.name)
				&& workspace.resolver.redefinesOrIs(newer, older);
	}

	private static String renamed(Element older, Element newer) {
		return "'" + older.name + "' was renamed to '" + newer.name + "' in '" + newer.owner.name
				+ "'; both names are one feature";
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
