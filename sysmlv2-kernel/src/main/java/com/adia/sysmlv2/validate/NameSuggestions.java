package com.adia.sysmlv2.validate;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ids;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.Refs;
import com.adia.sysmlv2.model.Words;
import com.adia.sysmlv2.resolve.Workspace;

/**
 * Gives every name that cannot be found a repair: the name that was probably meant, or where the same
 * name is declared and how to import it. Indexes are built once, and only if something is unresolved.
 */
final class NameSuggestions extends Rules {
	/** More unresolved names than this keep the general repair, so that a broken file stays quick. */
	private static final int LIMIT = 500;
	private static final List<String> COMMON = List.of("ScalarValues", "ISQ", "SI");

	/** Where the reference that failed stands, which decides what may be meant. */
	private enum Place { TYPE, REDEFINITION, UNIT, OTHER }

	/** A reference that failed, with the namespace it was selected from if it is part of a chain. */
	private record Lost(Ref ref, Element from, Place place) {
	}

	/** The libraries whose members are units. */
	private static final List<String> UNIT_LIBRARIES = List.of("SI", "USCustomaryUnits");
	private static final int LISTED = 6;

	private final Map<List<Object>, Lost> lost = new HashMap<>();
	private final Map<String, List<Element>> model = new HashMap<>();
	private final Map<Element, Set<Element>> visible = new IdentityHashMap<>();
	/** The closest name declared in one namespace, shared by everything that looks from inside it. */
	private final Map<List<Object>, String> near = new HashMap<>();
	private final Map<List<Object>, List<String>> declared = new HashMap<>();
	private Map<String, List<String>> units;

	NameSuggestions(Workspace workspace) {
		super(workspace);
	}

	void run() {
		List<Diagnostic> all = workspace.diagnostics;
		if (all.stream().noneMatch(NameSuggestions::isLost)) return;
		index();
		int done = 0;
		for (int i = 0; i < all.size() && done < LIMIT; i++) {
			Diagnostic d = all.get(i);
			if (!isLost(d) || d.element() == null) continue;
			Lost found = lost.get(List.of(d.file(), d.start(), d.end()));
			if (found == null) continue;
			done++;
			String fix = fix(found, d.element());
			if (fix != null) all.set(i, d.withFix(fix));
		}
	}

	private static boolean isLost(Diagnostic d) {
		return d.code().equals("UNRESOLVED") || d.code().equals("REDEFINITION");
	}

	private void index() {
		for (Element e : workspace.elements) {
			if (e.name != null) model.computeIfAbsent(e.name, k -> new ArrayList<>(1)).add(e);
		}
		for (Element root : workspace.roots) {
			Refs.forEach(root, (writer, ref) -> {
				if (ref.target == null) remember(writer, ref, null);
			});
			Elements.walk(root, true, e -> Elements.forEachExpression(e, x -> selections(x, e)));
		}
	}

	/** Names selected from an expression are sought in its type; those in '[...]' are units. */
	private void selections(Expr x, Element context) {
		if (x.kind == Expr.Kind.BODY) return;
		boolean selection = x.kind == Expr.Kind.CHAIN || x.kind == Expr.Kind.ARROW && ".".equals(x.op);
		if (selection && x.ref != null && x.ref.target == null) {
			Expr left = x.args.get(0);
			if (left.ref != null && left.ref.target != null) remember(context, x.ref, left.ref.target);
		}
		if (x.kind == Expr.Kind.QUANTITY) units(x.args.get(1), context);
		x.args.forEach(arg -> selections(arg, context));
	}

	private void units(Expr x, Element context) {
		if (x.ref != null && x.ref.target == null) {
			lost.put(List.of(context.file, x.ref.start(), x.ref.end()), new Lost(x.ref, null, Place.UNIT));
		}
		x.args.forEach(arg -> units(arg, context));
	}

	private void remember(Element writer, Ref ref, Element from) {
		List<Object> key = List.of(writer.file, ref.start(), ref.end());
		Place place = writer.redefines.contains(ref) ? Place.REDEFINITION
				: writer.types.contains(ref) || writer.isDefinition() && writer.specializes.contains(ref) ? Place.TYPE
						: Place.OTHER;
		if (from != null || !lost.containsKey(key)) lost.put(key, new Lost(ref, from, place));
	}

	private String fix(Lost found, Element context) {
		Ref ref = found.ref();
		int at = 0;
		while (at < ref.segments.size() && ref.segments.get(at).target != null) at++;
		if (at == ref.segments.size()) at--;
		String name = ref.segments.get(at).name;
		Element from = at > 0 ? ref.segments.get(at - 1).target : found.from();
		if (from != null) return member(name, from);
		if (found.place() == Place.REDEFINITION && ref.segments.size() == 1) return redefinition(name, context);
		if (found.place() == Place.UNIT) return unit(name, context);
		return lexical(name, context, found.place() == Place.TYPE && at == ref.segments.size() - 1);
	}

	/** A name selected from an element that does not have it. */
	private String member(String name, Element from) {
		Set<String> has = names(members(from), false);
		String near = nearest(name, has);
		if (near != null) return "Did you mean '" + near + "'? '" + ModelFacts.name(from) + "' has no '" + name + "'.";
		boolean untyped = from.isFeature() && from.types.isEmpty() && from.specializes.isEmpty()
				&& from.redefines.isEmpty() && from.references.isEmpty() && has.isEmpty();
		if (untyped) {
			String keyword = "subject".equals(from.role) ? "subject" : "part";
			return "'" + ModelFacts.name(from) + "' has no type, so it has no '" + name + "': give it one, for example '"
					+ keyword + " " + ModelFacts.name(from) + " : Car;'.";
		}
		return has.isEmpty() ? null
				: "'" + ModelFacts.name(from) + "' has no '" + name + "'. It has: " + listed(has) + ".";
	}

	/** ':>>' on a name that the owner does not inherit: what it does inherit. */
	private String redefinition(String name, Element redefining) {
		Element owner = redefining.owner;
		if (owner == null || owner.isNamespaceOnly()) return null;
		Set<String> inherited = new LinkedHashSet<>();
		for (Element type : workspace.resolver.closure(owner)) {
			if (type == owner) continue;
			for (Element child : type.children) {
				if (child != redefining && child.name != null && child.isFeature()) inherited.add(child.name);
			}
		}
		String of = owner.types.isEmpty() ? ModelFacts.name(owner) : owner.types.get(0).simpleName();
		String near = nearest(name, inherited);
		if (near != null) return "Did you mean '" + near + "'? It is a feature of '" + of + "' that can be redefined.";
		if (!inherited.isEmpty()) {
			return "'" + of + "' has no feature '" + name + "'; it has: " + listed(inherited)
					+ ". Redefine one of these, or declare '" + name + "' without ':>>'.";
		}
		if (owner.types.isEmpty() && owner.specializes.isEmpty() && owner.redefines.isEmpty()) {
			return "'" + ModelFacts.name(owner) + "' has no type, so there is nothing to redefine: give it one "
					+ "(': TypeName') or remove ':>>'.";
		}
		return null;
	}

	private static String listed(Set<String> names) {
		String shown = String.join(", ", names.stream().limit(LISTED).toList());
		return names.size() > LISTED ? shown + ", ..." : shown;
	}

	/** A unit by its symbol or name in the unit libraries, or the closest ones. */
	private String unit(String name, Element context) {
		String close = closest(name, context, false);
		if (close != null) return "Did you mean '" + close + "'? Names are case sensitive.";
		if (units == null) units = unitNames();
		List<String> exact = units.get(name);
		if (exact != null) {
			String library = exact.get(0).substring(0, exact.get(0).indexOf("::"));
			return "'" + name + "' is a unit of " + library + ": write " + exact.get(0) + " or add 'private import "
					+ library + "::*;'.";
		}
		int allowed = name.length() < 3 ? 0 : name.length() < 6 ? 1 : 2;
		List<Map.Entry<String, List<String>>> near = units.entrySet().stream()
				.filter(u -> u.getKey().equalsIgnoreCase(name) || u.getKey().length() > 1
						&& Math.abs(u.getKey().length() - name.length()) <= allowed
						&& Words.distance(name, u.getKey()) <= allowed)
				.sorted(Comparator.<Map.Entry<String, List<String>>>comparingInt(u -> Words.distance(name, u.getKey()))
						.thenComparingInt(u -> u.getValue().get(0).startsWith("SI::") ? 0 : 1)
						.thenComparingInt(u -> u.getKey().length()).thenComparing(u -> u.getKey()))
				.limit(3).toList();
		if (near.isEmpty()) return null;
		String first = near.get(0).getValue().get(0);
		return "Did you mean the unit " + String.join(" or ", near.stream().map(u -> u.getValue().get(0)).toList())
				+ "? Write " + first + " or add 'private import " + first.substring(0, first.indexOf("::")) + "::*;'.";
	}

	/** Symbol and long name of every unit, each with how to write it in full. */
	private Map<String, List<String>> unitNames() {
		Map<String, List<String>> found = new HashMap<>();
		for (List<Element> same : workspace.library.named().values()) {
			for (Element e : same) {
				if (!e.metaclass.equals("AttributeUsage") || e.owner.owner == null || e.owner.owner.owner != null
						|| !UNIT_LIBRARIES.contains(e.owner.name)) continue;
				for (String written : new String[] { e.declaredShortName, e.declaredName }) {
					if (written == null) continue;
					found.computeIfAbsent(written, k -> new ArrayList<>(1)).add(e.owner.name + "::" + Ids.quote(written));
				}
			}
		}
		found.values().forEach(list -> list.sort(null));
		return found;
	}

	/** Names that can be written at the element, the closest first. */
	private String usable(String name, Element context, boolean type) {
		Set<String> found = new LinkedHashSet<>();
		for (Element s = context; s != null && found.size() <= LISTED; s = s.owner) {
			for (Element e : visibleIn(s)) {
				if (e != context && !e.isLibrary && (type ? e.isDefinition() : e.isFeature())) found.add(e.name);
			}
		}
		if (found.isEmpty()) return null;
		return "Nothing named '" + name + "' can be seen here. " + (type ? "Definitions" : "Names")
				+ " you can use: " + listed(found) + ".";
	}

	private static Set<String> names(Set<Element> candidates, boolean type) {
		Set<String> found = new LinkedHashSet<>();
		for (Element e : candidates) {
			if (!type || e.isDefinition()) found.add(e.name);
		}
		return found;
	}

	private String lexical(String name, Element context, boolean type) {
		String close = closest(name, context, type);
		if (close != null) return "Did you mean '" + close + "'? Names are case sensitive.";
		List<String> places = declared.computeIfAbsent(List.of(name, type), k -> places(name, type)).stream()
				.filter(p -> !p.equals(context.qualifiedName)).toList();
		if (places.isEmpty()) return usable(name, context, type);
		String first = places.get(0);
		int cut = first.lastIndexOf("::");
		String imported = cut < 0 ? "" : " or add 'private import " + first.substring(0, cut) + "::*;'";
		return "'" + name + "' is declared as " + String.join(", ", places) + ". Write " + first + imported + ".";
	}

	/** The closest name that can be written at the element: of it, its owners, generals and imports. */
	private String closest(String name, Element context, boolean type) {
		List<Element> namespaces = new ArrayList<>();
		for (Element s = context; s != null; s = s.owner) namespaces.add(s);
		namespaces.addAll(workspace.roots);
		Set<String> found = new LinkedHashSet<>();
		for (Element s : namespaces) {
			// A namespace further out is only reached if no closer one answers exactly.
			String best = near.computeIfAbsent(List.of(s, name, type),
					k -> Objects.requireNonNullElse(nearest(name, names(visibleIn(s), type)), ""));
			if (!best.isEmpty()) found.add(best);
		}
		return nearest(name, found);
	}

	/** Where else the name is declared: in the model first, else in the libraries. */
	private List<String> places(String name, boolean type) {
		List<String> found = new ArrayList<>(3);
		for (Element e : model.getOrDefault(name, List.of())) {
			if (found.size() < 3 && (!type || e.isDefinition()) && e.qualifiedName != null
					&& e.qualifiedName.contains("::")) {
				found.add(e.qualifiedName);
			}
		}
		if (!found.isEmpty()) return found;
		workspace.library.named().getOrDefault(name, List.of()).stream()
				.filter(e -> e.qualifiedName != null && e.visibility.equals("public") && (!type || e.isDefinition()))
				.sorted((a, b) -> Integer.compare(rank(a), rank(b))).map(e -> e.qualifiedName).distinct().limit(3)
				.forEach(found::add);
		return found;
	}

	private static int rank(Element e) {
		int cut = e.qualifiedName.indexOf("::");
		int at = COMMON.indexOf(cut < 0 ? e.qualifiedName : e.qualifiedName.substring(0, cut));
		// Members of a common package come first, the deeper a declaration the later.
		return (at < 0 ? COMMON.size() : at) * 100 + e.qualifiedName.split("::").length;
	}

	/** The members of a namespace, its generals and its imports. */
	private Set<Element> visibleIn(Element namespace) {
		Set<Element> known = visible.get(namespace);
		if (known != null) return known;
		Set<Element> found = new LinkedHashSet<>(members(namespace));
		for (Element child : namespace.children) {
			if (!child.isImport() || child.target == null || child.target.target == null) continue;
			Element target = child.target.target;
			if (!child.importNamespace) {
				if (target.name != null) found.add(target);
			} else {
				for (Element member : target.children) {
					if (member.name != null && member.visibility.equals("public")) found.add(member);
				}
			}
		}
		visible.put(namespace, found);
		return found;
	}

	private Set<Element> members(Element e) {
		Set<Element> found = new LinkedHashSet<>();
		for (Element type : e.isNamespaceOnly() ? List.of(e) : workspace.resolver.closure(e)) {
			for (Element child : type.children) {
				if (child.name != null) found.add(child);
			}
		}
		return found;
	}

	/** The closest candidate within an edit distance that fits the length of the name, or null. */
	private static String nearest(String name, Set<String> candidates) {
		int allowed = name.length() < 3 ? 0 : name.length() < 6 ? 1 : name.length() < 10 ? 2 : 3;
		String best = null;
		int distance = allowed + 1;
		for (String candidate : candidates) {
			if (candidate.equals(name)) continue;
			if (candidate.equalsIgnoreCase(name)) return candidate;
			if (Math.abs(candidate.length() - name.length()) >= distance) continue;
			int found = Words.distance(name, candidate);
			if (found < distance) {
				distance = found;
				best = candidate;
			}
		}
		return best;
	}
}
