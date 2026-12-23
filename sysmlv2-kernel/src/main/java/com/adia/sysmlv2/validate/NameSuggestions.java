package com.adia.sysmlv2.validate;

import java.util.ArrayList;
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
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.Refs;
import com.adia.sysmlv2.resolve.Workspace;

/**
 * Gives every name that cannot be found a repair: the name that was probably meant, or where the same
 * name is declared and how to import it. Indexes are built once, and only if something is unresolved.
 */
final class NameSuggestions extends Rules {
	/** More unresolved names than this keep the general repair, so that a broken file stays quick. */
	private static final int LIMIT = 500;
	private static final List<String> COMMON = List.of("ScalarValues", "ISQ", "SI");

	/**
	 * A reference that failed, the namespace it was selected from if it is part of a chain, and whether
	 * a definition is wanted there.
	 */
	private record Lost(Ref ref, Element from, boolean type) {
	}

	private final Map<List<Object>, Lost> lost = new HashMap<>();
	private final Map<String, List<Element>> model = new HashMap<>();
	private final Map<Element, Set<Element>> visible = new IdentityHashMap<>();
	/** The closest name declared in one namespace, shared by everything that looks from inside it. */
	private final Map<List<Object>, String> near = new HashMap<>();
	private final Map<List<Object>, List<String>> declared = new HashMap<>();

	NameSuggestions(Workspace workspace) {
		super(workspace);
	}

	void run() {
		List<Diagnostic> all = workspace.diagnostics;
		if (all.stream().noneMatch(d -> d.code().equals("UNRESOLVED"))) return;
		index();
		int done = 0;
		for (int i = 0; i < all.size() && done < LIMIT; i++) {
			Diagnostic d = all.get(i);
			if (!d.code().equals("UNRESOLVED") || d.element() == null) continue;
			Lost found = lost.get(List.of(d.file(), d.start(), d.end()));
			if (found == null) continue;
			done++;
			String fix = fix(found, d.element());
			if (fix != null) all.set(i, d.withFix(fix));
		}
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

	/** Names selected from an expression are sought in the type of what they are selected from. */
	private void selections(Expr x, Element context) {
		if (x.kind == Expr.Kind.BODY) return;
		boolean selection = x.kind == Expr.Kind.CHAIN || x.kind == Expr.Kind.ARROW && ".".equals(x.op);
		if (selection && x.ref != null && x.ref.target == null) {
			Expr left = x.args.get(0);
			if (left.ref != null && left.ref.target != null) remember(context, x.ref, left.ref.target);
		}
		x.args.forEach(arg -> selections(arg, context));
	}

	private void remember(Element writer, Ref ref, Element from) {
		List<Object> key = List.of(writer.file, ref.start(), ref.end());
		boolean type = writer.types.contains(ref) || writer.isDefinition() && writer.specializes.contains(ref);
		if (from != null || !lost.containsKey(key)) lost.put(key, new Lost(ref, from, type));
	}

	private String fix(Lost found, Element context) {
		Ref ref = found.ref();
		int at = 0;
		while (at < ref.segments.size() && ref.segments.get(at).target != null) at++;
		if (at == ref.segments.size()) at--;
		String name = ref.segments.get(at).name;
		Element from = at > 0 ? ref.segments.get(at - 1).target : found.from();
		if (from != null) {
			String near = nearest(name, names(members(from), false));
			return near == null ? null : "Did you mean '" + near + "'? '" + ModelFacts.name(from) + "' has no '" + name
					+ "'.";
		}
		return lexical(name, context, found.type() && at == ref.segments.size() - 1);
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
		List<String> places = declared.computeIfAbsent(List.of(name, type), k -> places(name, type));
		if (places.isEmpty()) return null;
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
			int found = distance(name, candidate);
			if (found < distance) {
				distance = found;
				best = candidate;
			}
		}
		return best;
	}

	private static int distance(String a, String b) {
		int[] before = new int[b.length() + 1];
		int[] last = new int[b.length() + 1];
		int[] next = new int[b.length() + 1];
		for (int j = 0; j <= b.length(); j++) last[j] = j;
		for (int i = 1; i <= a.length(); i++) {
			next[0] = i;
			for (int j = 1; j <= b.length(); j++) {
				int cost = a.charAt(i - 1) == b.charAt(j - 1) ? 0 : 1;
				next[j] = Math.min(Math.min(next[j - 1] + 1, last[j] + 1), last[j - 1] + cost);
				if (i > 1 && j > 1 && a.charAt(i - 1) == b.charAt(j - 2) && a.charAt(i - 2) == b.charAt(j - 1)) {
					next[j] = Math.min(next[j], before[j - 2] + 1);
				}
			}
			int[] free = before;
			before = last;
			last = next;
			next = free;
		}
		return last[b.length()];
	}
}
