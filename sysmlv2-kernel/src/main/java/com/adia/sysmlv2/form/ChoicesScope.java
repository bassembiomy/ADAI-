package com.adia.sysmlv2.form;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ids;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.resolve.Resolver;
import com.adia.sysmlv2.resolve.Workspace;
import com.adia.sysmlv2.syntax.Keywords;

/** What can be named from the place of one element, and by which shortest name. */
final class ChoicesScope {
	/** How deep a feature is looked into for something that fits. */
	private static final int DEPTH = 4;

	final Workspace workspace;
	final Resolver resolver;
	final Element element;
	/** Where names in an expression are read from: the element itself, or the owner of one still to be made. */
	final Element scope;
	/** Where the names of its references and ends are read from. */
	final Element from;
	/** The element as far as it exists: it is never offered to itself. */
	final Element self;

	ChoicesScope(Workspace workspace, Element element, boolean draft) {
		this.workspace = workspace;
		this.resolver = workspace.resolver;
		this.element = element;
		this.scope = draft ? element.owner : element;
		this.self = draft ? null : element;
		this.from = element.owner == null ? scope : draft ? scope : Resolver.referenceScope(element);
	}

	static String written(String name, Element in) {
		boolean kerml = in.file != null && in.file.isKerml();
		return (kerml ? Keywords.KERML : Keywords.SYSML).contains(name) ? "'" + name + "'" : Ids.quote(name);
	}

	/** The shortest name that denotes the target when read from {@code from}; null if it has none. */
	String name(Element target, Element from) {
		List<String> names = new ArrayList<>();
		for (Element e = target; e != null && e.owner != null; e = e.owner) {
			if (e.name == null) return null;
			names.add(0, e.name);
		}
		for (int first = names.size() - 1; first >= 0; first--) {
			Ref ref = new Ref();
			for (String part : names.subList(first, names.size())) ref.segments.add(new Ref.Segment(part, 0, 0, false));
			Element found = from == null ? null : resolver.resolve(ref, from, self);
			if (found == target) {
				return String.join("::", names.subList(first, names.size()).stream().map(n -> written(n, scope)).toList());
			}
		}
		return null;
	}

	/** True for what may be named at all: it has a name and is a thing of the model, not a note about it. */
	static boolean nameable(Element e) {
		return e.name != null && !Facts.isNote(e) && !e.isImport() && !Facts.isInitial(e) && !Facts.isFilter(e)
				&& !Facts.isKeyword(e);
	}

	/**
	 * The named members of an element by name, its own first and then those it inherits. What the standard library
	 * gives every element of a sort is left out; what is inherited from a named library type is not.
	 */
	Map<String, Element> members(Element of) {
		Map<String, Element> found = new LinkedHashMap<>();
		List<Element> pending = new ArrayList<>(List.of(of));
		Set<Element> seen = new HashSet<>();
		for (int i = 0; i < pending.size() && i < 60; i++) {
			Element type = pending.get(i);
			if (!seen.add(type) || type.index == null) continue;
			for (Element child : type.children) {
				if (!nameable(child) || type != of && child.visibility.equals("private")) continue;
				found.putIfAbsent(child.name, child);
			}
			for (Element general : resolver.generals(type)) {
				if (!general.isLibrary || stated(type, general)) pending.add(general);
			}
		}
		return found;
	}

	private static boolean stated(Element by, Element general) {
		for (List<Ref> refs : List.of(by.types, by.specializes, by.redefines, by.references)) {
			for (Ref ref : refs) {
				if (ref.target == general) return true;
			}
		}
		return false;
	}

	/**
	 * What is seen from the place without a path: the members of the owners around it, nearest first, then what
	 * their imports bring in and what the packages of the model hold.
	 */
	List<Element> visible(Element start, Predicate<Element> wanted) {
		Set<Element> found = new java.util.LinkedHashSet<>();
		for (Element s = start; s != null; s = s.owner) {
			members(s).values().forEach(found::add);
			if (s.imports == null) continue;
			for (Element imported : s.imports) {
				Element target = imported.target == null ? null : imported.target.target;
				if (target == null || target.isLibrary) continue;
				if (imported.importNamespace) members(target).values().stream()
						.filter(c -> c.visibility.equals("public")).forEach(found::add);
				else found.add(target);
			}
		}
		for (Element e : workspace.elements) {
			if (e.owner != null && (e.owner.isNamespaceOnly()) && nameable(e)) found.add(e);
		}
		return found.stream().filter(e -> e != self && wanted.test(e)).toList();
	}

	/** Whether one looks into it for something to connect or refer to; a requirement or a constraint is no such holder. */
	static boolean holds(Element e) {
		return !Facts.isRequirement(e) && !e.metaclass.endsWith("ConstraintUsage") && !Facts.isConnector(e);
	}

	/** What an element gets from its general types, without its own members. */
	Map<String, Element> inherited(Element of) {
		Map<String, Element> found = new LinkedHashMap<>();
		for (Element general : resolver.generals(of)) {
			if (general.isLibrary && !stated(of, general)) continue;
			members(general).forEach((name, member) -> {
				if (!member.visibility.equals("private")) found.putIfAbsent(name, member);
			});
		}
		return found;
	}

	/** True if the element has, at some depth, a member that fits: it can then be opened. */
	boolean inside(Element of, Predicate<Element> wanted) {
		return holds(of) && inside(of, wanted, DEPTH, new IdentityHashMap<>());
	}

	private boolean inside(Element of, Predicate<Element> wanted, int depth, Map<Element, Boolean> seen) {
		if (depth == 0 || seen.put(of, true) != null || of.isNamespaceOnly()) return false;
		Collection<Element> members = members(of).values();
		return members.stream().anyMatch(c -> c != self && wanted.test(c))
				|| members.stream().anyMatch(c -> c.isFeature() && holds(c) && inside(c, wanted, depth - 1, seen));
	}
}
