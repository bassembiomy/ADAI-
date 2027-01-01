package com.adia.sysmlv2.resolve;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.Deadline;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;

/**
 * KerML name resolution over one set of root namespaces. Results are memoized per instance, so an
 * instance serves one request; resolved library references are read and never written again.
 */
public final class Resolver {
	enum Access {
		/** Lexical lookup from within: every membership and import. */
		INSIDE,
		/** Seen from a specialization: non-private. */
		INHERITED,
		/** Seen from anywhere else: public only. */
		OUTSIDE
	}

	private static final int MAX_DEPTH = 400;

	private final Map<String, List<Element>> global = new HashMap<>();
	private final Map<Element, Map<Access, Map<String, Element>>> memo = new IdentityHashMap<>();
	private final Map<Element, List<Element>> generals = new IdentityHashMap<>();
	private final Map<Element, List<Element>> composed = new HashMap<>(0);
	private final Map<List<Object>, Element> compositions = new HashMap<>(0);
	/** Redefinitions whose namesakes are being looked for, which looking must not start again. */
	private final Set<Element> finding = new HashSet<>();
	private final Map<String, Element> implicit = new HashMap<>();
	/** Metadata applied from elsewhere with 'about', by annotated element; empty until the model is linked. */
	private final Map<Element, List<Element>> annotations = new IdentityHashMap<>();
	private final Set<Ref> resolving = new HashSet<>();
	private final Map<Element, Set<String>> visiting = new IdentityHashMap<>();
	private final Set<Element> expanding = new HashSet<>();
	/**
	 * Names already searched for in vain within the current lookup. Without this, packages that import
	 * each other are searched once per path between them, which grows exponentially.
	 */
	private final Map<Element, Set<String>> exhausted = new IdentityHashMap<>();
	/** Number of lookups abandoned because of a cycle; partial answers are never memoized. */
	private int cuts;
	private int depth;

	public Resolver(List<Element> roots) {
		for (Element root : roots) {
			for (Map.Entry<String, List<Element>> entry : root.index.entrySet()) {
				global.computeIfAbsent(entry.getKey(), k -> new ArrayList<>(1)).addAll(entry.getValue());
			}
		}
	}

	void linked(List<Element> elements) {
		for (Element e : elements) {
			for (Ref about : e.about) {
				if (e.metaclass.startsWith("Metadata") && about.target != null) {
					annotations.computeIfAbsent(about.target, k -> new ArrayList<>(1)).add(e);
				}
			}
		}
	}

	List<Element> annotationsAbout(Element e) {
		return annotations.getOrDefault(e, List.of());
	}

	/** Looks up a '::' separated path from the global namespace. */
	public Element find(String qualifiedName) {
		Element current = null;
		for (String part : qualifiedName.split("::")) {
			current = current == null ? global(part, null) : member(current, part, Access.INSIDE, null);
			if (current == null) return null;
		}
		return current;
	}

	/* ---- references ---- */

	/** Resolves a reference whose first name is looked up lexically from {@code scope}. */
	public Element resolve(Ref ref, Element scope, Element exclude) {
		if (ref.resolved) return ref.target;
		if (!resolving.add(ref)) {
			cuts++;
			return null;
		}
		int before = cuts;
		Ref.Segment first = ref.segments.get(0);
		Element current = ref.global ? global(first.name, exclude) : lexical(scope, first.name, exclude);
		return complete(ref, scope, current, before);
	}

	/**
	 * The namespace a reference subsetting is read in: a connector end names features outside its
	 * connector, so its own siblings cannot capture the name.
	 */
	public static Element referenceScope(Element e) {
		boolean connectorEnd = e.isEnd && e.owner != null && e.owner.isFeature() && e.owner.owner != null;
		return connectorEnd ? e.owner.owner : e.owner;
	}

	/** The subject of 'satisfy ... by x', which may also name something only visible inside. */
	Element resolveSubject(Ref ref, Element satisfy) {
		if (ref.resolved) return ref.target;
		int before = cuts;
		String name = ref.segments.get(0).name;
		resolving.add(ref);
		Element found = lexical(satisfy.owner, name, satisfy);
		if (found == null) found = member(satisfy, name, Access.INSIDE, satisfy);
		return complete(ref, satisfy.owner, found, before);
	}

	/** Resolves a redefined feature, which is first sought among what the owner inherits. */
	public Element resolveRedefinition(Ref ref, Element feature) {
		if (ref.resolved) return ref.target;
		if (ref.segments.size() > 1 || feature.owner == null) return resolve(ref, feature.owner, feature);
		if (!resolving.add(ref)) {
			cuts++;
			return null;
		}
		int before = cuts;
		String name = ref.segments.get(0).name;
		Element found = inherited(feature.owner, name, Access.INHERITED, feature);
		if (found == null) found = lexical(feature.owner, name, feature);
		return complete(ref, feature.owner, found, before);
	}

	/** Resolves a name that must be a member of a known namespace, such as a named argument. */
	public Element resolveMember(Ref ref, Element namespace) {
		if (ref.resolved) return ref.target;
		int before = cuts;
		resolving.add(ref);
		Element current = member(namespace, ref.segments.get(0).name, Access.OUTSIDE, null);
		return complete(ref, namespace, current, before);
	}

	private Element complete(Ref ref, Element scope, Element current, int before) {
		ref.segments.get(0).target = current;
		for (int i = 1; current != null && i < ref.segments.size(); i++) {
			Ref.Segment segment = ref.segments.get(i);
			Access access = isWithin(scope, current) ? Access.INSIDE : Access.OUTSIDE;
			current = member(current, segment.name, access, null);
			segment.target = current;
		}
		resolving.remove(ref);
		ref.target = current;
		ref.resolved = current != null || before == cuts;
		return current;
	}

	private static boolean isWithin(Element scope, Element namespace) {
		for (Element s = scope; s != null; s = s.owner) {
			if (s == namespace) return true;
		}
		return false;
	}

	/* ---- member lookup ---- */

	private Element lexical(Element scope, String name, Element exclude) {
		for (Element s = scope; s != null; s = s.owner) {
			Element found = member(s, name, Access.INSIDE, exclude);
			if (found != null) return found;
		}
		return global(name, exclude);
	}

	private Element global(String name, Element exclude) {
		List<Element> candidates = global.get(name);
		if (candidates == null) return null;
		for (Element candidate : candidates) {
			if (candidate != exclude) return dealias(candidate);
		}
		return null;
	}

	Element member(Element namespace, String name, Access access, Element exclude) {
		List<Element> owned = namespace.index.get(name);
		if (owned != null) {
			for (Element candidate : owned) {
				if (candidate != exclude && visible(candidate, access)) {
					Element target = dealias(candidate);
					if (target != null) return target;
				}
			}
		}
		Map<String, Element> cache = cache(namespace, access);
		if (cache.containsKey(name)) {
			Element cached = cache.get(name);
			return cached == exclude ? null : cached;
		}
		Set<String> names = visiting.computeIfAbsent(namespace, k -> new HashSet<>(4));
		String key = access.ordinal() + name;
		String search = exclude == null ? key : key + '/' + System.identityHashCode(exclude);
		if (depth > MAX_DEPTH || exhausted.getOrDefault(namespace, Set.of()).contains(search) || !names.add(key)) {
			cuts++;
			return null;
		}
		Deadline.check();
		depth++;
		int before = cuts;
		Element found = inherited(namespace, name, access, exclude);
		if (found == null) found = imported(namespace, name, access);
		depth--;
		names.remove(key);
		if (found != exclude && (found != null || before == cuts)) cache.put(name, found);
		else if (found == null) exhausted.computeIfAbsent(namespace, k -> new HashSet<>(4)).add(search);
		if (depth == 0) exhausted.clear();
		return found == exclude ? null : found;
	}

	private Map<String, Element> cache(Element namespace, Access access) {
		return memo.computeIfAbsent(namespace, k -> new EnumMap<>(Access.class)).computeIfAbsent(access,
				k -> new HashMap<>(4));
	}

	private static boolean visible(Element e, Access access) {
		return switch (access) {
			case INSIDE -> true;
			case INHERITED -> !e.visibility.equals("private");
			case OUTSIDE -> e.visibility.equals("public");
		};
	}

	/** Follows alias memberships; 'first x;' memberships are not names. */
	private Element dealias(Element e) {
		if (!e.metaclass.equals("Membership")) return e;
		return e.target == null ? null : resolve(e.target, e.owner, e);
	}

	private Element inherited(Element namespace, String name, Access access, Element exclude) {
		if (namespace.isNamespaceOnly()) return null;
		Access from = access == Access.OUTSIDE ? Access.OUTSIDE : Access.INHERITED;
		Element best = null;
		for (Element general : generals(namespace)) {
			Element found = member(general, name, from, exclude);
			if (found == null || found == exclude) continue;
			if (best == null || redefines(found, best)
					|| !redefines(best, found) && found.owner != best.owner && found.owner != null && best.owner != null
							&& conforms(found.owner, best.owner)) best = found;
		}
		return best != null ? best : ofValue(namespace, name, from, exclude);
	}

	/**
	 * A member of the result of a feature's value. KerML types a feature by it (checkFeatureValuationSpecialization)
	 * if the feature specializes nothing itself and has no direction; a parameter, such as a subject, gets none.
	 */
	private Element ofValue(Element feature, String name, Access access, Element exclude) {
		if (feature.value == null || feature.direction != null || !feature.types.isEmpty()
				|| !feature.specializes.isEmpty() || !feature.redefines.isEmpty() || !feature.references.isEmpty()) {
			return null;
		}
		Expr x = feature.value.expr;
		if (x.kind != Expr.Kind.NAME && x.kind != Expr.Kind.NEW) return null;
		Element result = resolve(x.ref, feature, null);
		return result == null || result == feature ? null : member(result, name, access, exclude);
	}

	/** True if {@code feature} redefines {@code other}, directly or indirectly, as far as resolved. */
	private boolean redefines(Element feature, Element other) {
		List<Element> pending = new ArrayList<>(List.of(feature));
		Set<Element> seen = new HashSet<>();
		for (int i = 0; i < pending.size() && i < 1000; i++) {
			for (Ref ref : pending.get(i).redefines) {
				if (ref.target == other) return true;
				if (ref.target != null && seen.add(ref.target)) pending.add(ref.target);
			}
		}
		return false;
	}

	private Element imported(Element namespace, String name, Access access) {
		for (Element imp : namespace.imports) {
			if (imp.target == null) continue; // an import still being typed
			if (access == Access.OUTSIDE && !imp.visibility.equals("public")) continue;
			if (access == Access.INHERITED && imp.visibility.equals("private")) continue;
			Element target = resolve(imp.target, namespace, imp);
			if (target == null) continue;
			Element found = imp.importNamespace ? member(target, name, inner(imp), null)
					: importsName(imp, target, name) ? target : null;
			if (found == null && imp.importRecursive) found = nested(target, name, inner(imp), 0);
			if (found != null && passesFilters(found, imp, namespace)) return found;
		}
		return null;
	}

	/** Import brackets and the namespace's 'filter' members restrict what a namespace import brings in. */
	private boolean passesFilters(Element found, Element imp, Element namespace) {
		if (!imp.importNamespace && !imp.importRecursive) return true;
		for (Expr condition : imp.extraExpressions) {
			if (Boolean.FALSE.equals(Filters.test(this, condition, imp, found))) return false;
		}
		for (Element member : namespace.children) {
			if (member.metaclass.equals("ElementFilterMembership")
					&& Boolean.FALSE.equals(Filters.test(this, member.expression, member, found))) {
				return false;
			}
		}
		return true;
	}

	/** A membership import brings in the imported name; through an alias that is only the alias. */
	private static boolean importsName(Element imp, Element target, String name) {
		String written = imp.target.simpleName();
		if (name.equals(written)) return true;
		boolean alias = !written.equals(target.name) && !written.equals(target.declaredShortName);
		return !alias && (name.equals(target.name) || name.equals(target.declaredShortName));
	}

	private static Access inner(Element imp) {
		return imp.importAll ? Access.INSIDE : Access.OUTSIDE;
	}

	private Element nested(Element namespace, String name, Access access, int level) {
		for (Element child : namespace.children) {
			if (level > 40 || !visible(child, access) || child.name == null) continue;
			Element found = member(child, name, access, null);
			if (found == null) found = nested(child, name, access, level + 1);
			if (found != null) return found;
		}
		return null;
	}

	/* ---- generalizations ---- */

	/** Types whose members an element inherits: explicit ones, then the implicit library base. */
	public List<Element> generals(Element e) {
		List<Element> known = generals.get(e);
		if (known != null) return known;
		if (!expanding.add(e)) {
			cuts++;
			return List.of();
		}
		int before = cuts;
		List<Element> result = new ArrayList<>(3);
		for (Ref ref : e.types) add(result, e, resolve(ref, e.owner, e));
		for (Ref ref : e.specializes) add(result, e, resolve(ref, e.owner, e.isDefinition() ? null : e));
		for (Ref ref : e.references) add(result, e, resolve(ref, referenceScope(e), e));
		for (Ref ref : e.chains) add(result, e, resolve(ref, e.owner, e));
		for (Ref ref : e.redefines) {
			Element target = resolveRedefinition(ref, e);
			add(result, e, target);
			if (target != null) namesakes(ref, target, e).forEach(other -> add(result, e, other));
		}
		if (e.redefines.isEmpty()) implicitRedefinitions(e).forEach(implied -> add(result, e, implied));
		// A variant is implicitly one of its variation and so has its features.
		if ("variant".equals(e.role) && e.owner != null && e.owner.isVariation) add(result, e, e.owner);
		add(result, e, implicitBase(e));
		expanding.remove(e);
		if (before == cuts) generals.put(e, result);
		return result;
	}

	private static void add(List<Element> into, Element self, Element general) {
		if (general != null && general != self && !into.contains(general)) into.add(general);
	}

	private Element implicitBase(Element e) {
		String base = ImplicitTypes.of(e);
		if (base == null) return null;
		Element found = implicit.get(base);
		if (found == null) {
			found = find(base);
			if (found != null) implicit.put(base, found);
		}
		return found;
	}

	/** Subjects, objectives, connector ends and parameters redefine their counterparts without saying so. */
	private List<Element> implicitRedefinitions(Element e) {
		if (e.owner == null) return List.of();
		boolean byRole = "subject".equals(e.role) || "objective".equals(e.role) || "return".equals(e.role);
		boolean parameter = !byRole && isParameter(e) && !e.owner.isNamespaceOnly();
		if (!byRole && !e.isEnd && !parameter) return List.of();
		int position = 0;
		for (Element sibling : e.owner.children) {
			if (sibling == e) break;
			if (parameter ? isParameter(sibling) : sibling.isEnd) position++;
		}
		List<Element> counterparts = new ArrayList<>(1);
		for (Element general : generals(e.owner)) {
			Element found = byRole ? roleMember(general, e.role, 0)
					: parameter ? parameterMember(general, position, 0) : endMember(general, position, 0);
			if (found != null && found != e && !counterparts.contains(found)) counterparts.add(found);
		}
		if (counterparts.size() < 2) return counterparts;
		// Counterparts are compared by their owners only: asking what they redefine would recurse.
		return counterparts.stream()
				.filter(c -> counterparts.stream().noneMatch(o -> o != c && o.owner != c.owner && conforms(o.owner, c.owner)))
				.toList();
	}

	private static boolean isParameter(Element e) {
		return e.direction != null && e.role == null && !e.isEnd;
	}

	private Element parameterMember(Element type, int position, int level) {
		int count = 0;
		for (Element child : type.children) {
			if (!isParameter(child)) continue;
			if (count++ == position) return child;
		}
		if (count == 0 && level < 30) {
			for (Element general : generals(type)) {
				Element found = parameterMember(general, position, level + 1);
				if (found != null) return found;
			}
		}
		return null;
	}

	/** The features an element redefines, written or implied. */
	public List<Element> redefinedFeatures(Element e) {
		List<Element> result = new ArrayList<>(1);
		for (Ref ref : e.redefines) {
			Element target = resolveRedefinition(ref, e);
			if (target == null) continue;
			if (!result.contains(target)) result.add(target);
			for (Element other : namesakes(ref, target, e)) {
				if (!result.contains(other)) result.add(other);
			}
		}
		if (e.redefines.isEmpty()) {
			result.addAll(composed.containsKey(e) ? composed.get(e) : implicitRedefinitions(e));
		}
		return result;
	}

	/* ---- members inherited more than once under one name ---- */

	/**
	 * The other members that the owner of a redefinition inherits and that are the same feature as the
	 * one written: those of its name that share an origin and, a single value having no room for two,
	 * those of any name that redefine it. Redefining one of them redefines them all.
	 */
	private List<Element> namesakes(Ref ref, Element target, Element redefining) {
		Element owner = redefining.owner;
		if (owner == null || owner.isNamespaceOnly() || target.isLibrary || !target.isFeature()
				|| !finding.add(redefining)) return List.of();
		List<Element> found = new ArrayList<>(0);
		Set<Element> origins = origins(target);
		boolean single = single(origins);
		List<Element> inherited = new ArrayList<>(2);
		for (Element type : closure(owner)) {
			if (type == owner) continue;
			for (Element child : type.children) {
				if (child != redefining && child.isFeature() && !"variant".equals(child.role)
						&& (single || ref.segments.size() == 1 && ref.simpleName().equals(child.name))
						&& !Collections.disjoint(origins(child), origins)) inherited.add(child);
			}
		}
		for (Element candidate : unredefined(inherited)) {
			if (candidate != target) found.add(candidate);
		}
		finding.remove(redefining);
		return found;
	}

	/** True if each of these features has at most one value, as far as declared. */
	public static boolean single(Collection<Element> features) {
		return features.stream().allMatch(f -> f.multiplicity == null || f.multiplicity.text.equals("1")
				|| f.multiplicity.text.equals("1..1") || f.multiplicity.text.equals("0..1"));
	}

	/** The features of a name that an element inherits and none of the others redefines. */
	public List<Element> inheritedNamed(Element element, String name) {
		List<Element> found = new ArrayList<>(2);
		for (Element type : closure(element)) {
			if (type == element) continue;
			for (Element child : type.children) {
				if (name.equals(child.name) && child.isFeature() && !"variant".equals(child.role)) found.add(child);
			}
		}
		return found.size() < 2 ? found : unredefined(found);
	}

	/** The features that a feature goes back to and that redefine nothing themselves. */
	public Set<Element> origins(Element feature) {
		Set<Element> result = new LinkedHashSet<>();
		List<Element> pending = new ArrayList<>(List.of(feature));
		Set<Element> seen = new HashSet<>();
		for (int i = 0; i < pending.size() && i < 1000; i++) {
			Element next = pending.get(i);
			if (!seen.add(next)) continue;
			List<Element> redefined = redefinedFeatures(next).stream().filter(e -> !e.isLibrary).toList();
			if (redefined.isEmpty()) result.add(next);
			else pending.addAll(redefined);
		}
		if (result.isEmpty()) result.add(feature);
		return result;
	}

	/**
	 * The one member that several declarations of a name amount to in a context: it redefines all of
	 * them and so has everything each states. Null if they cannot be one, their multiplicities differing.
	 */
	public Element compose(Element context, List<Element> parts) {
		List<Object> key = new ArrayList<>(parts);
		key.add(context);
		Element known = compositions.get(key);
		if (known != null) return known;
		if (parts.stream().filter(p -> p.multiplicity != null).map(p -> p.multiplicity.text).distinct().count() > 1) {
			return null;
		}
		Element first = parts.get(0);
		Element result = new Element(first.metaclass);
		result.name = first.name;
		result.owner = context;
		result.file = first.file;
		result.start = first.start;
		result.end = first.end;
		result.id = first.id;
		result.qualifiedName = first.qualifiedName;
		result.role = first.role;
		result.direction = first.direction;
		result.isReference = first.isReference;
		result.isVariation = parts.stream().anyMatch(p -> p.isVariation);
		result.multiplicity = parts.stream().map(p -> p.multiplicity).filter(m -> m != null).findFirst().orElse(null);
		parts.forEach(p -> result.types.addAll(p.types));
		result.index = new HashMap<>(0);
		result.imports = List.of();
		composed.put(result, List.copyOf(parts));
		generals.put(result, List.copyOf(parts));
		compositions.put(key, result);
		return result;
	}

	/* ---- what applies among several ---- */

	/** The element and every user general of it, over all branches. */
	public Set<Element> closure(Element element) {
		Set<Element> result = new LinkedHashSet<>();
		List<Element> pending = new ArrayList<>(List.of(element));
		for (int i = 0; i < pending.size(); i++) {
			Element next = pending.get(i);
			if (next.isLibrary || !result.add(next)) continue;
			pending.addAll(generals(next));
		}
		return result;
	}

	/**
	 * True if {@code a} takes the place of {@code b}, both declaring the same thing: it redefines or
	 * specializes it, or it is declared by a specialization of the type that declares {@code b}.
	 */
	public boolean overrides(Element a, Element b) {
		if (a == b) return false;
		if (redefinesOrIs(a, b) || !a.isFeature() && conforms(a, b)) return true;
		return a.owner != null && b.owner != null && a.owner != b.owner && conforms(a.owner, b.owner)
				&& !conforms(b.owner, a.owner) && !redefinesOrIs(b, a);
	}

	/**
	 * Those of several declarations of the same thing that no other one overrides. Whatever order the
	 * types were searched in, these are the ones that apply.
	 */
	public List<Element> mostSpecific(Collection<Element> declarations) {
		List<Element> all = declarations.stream().distinct().toList();
		if (all.size() < 2) return all;
		return all.stream().filter(c -> all.stream().noneMatch(other -> overrides(other, c))).toList();
	}

	/** Of the members of an element and its generals, those that none of the others redefines. */
	public List<Element> unredefined(Collection<Element> members) {
		Set<Element> redefined = new HashSet<>();
		List<Element> pending = new ArrayList<>();
		members.forEach(m -> pending.addAll(redefinedFeatures(m)));
		while (!pending.isEmpty()) {
			Element next = pending.remove(pending.size() - 1);
			if (redefined.add(next)) pending.addAll(redefinedFeatures(next));
		}
		return members.stream().distinct().filter(m -> !redefined.contains(m)).toList();
	}

	/** True if the element is, or directly or indirectly redefines, the feature. */
	public boolean redefinesOrIs(Element element, Element feature) {
		if (element == feature) return true;
		Set<Element> seen = new HashSet<>();
		List<Element> pending = new ArrayList<>(redefinedFeatures(element));
		while (!pending.isEmpty()) {
			Element next = pending.remove(pending.size() - 1);
			if (next == feature) return true;
			if (seen.add(next)) pending.addAll(redefinedFeatures(next));
		}
		return false;
	}

	private Element roleMember(Element type, String role, int level) {
		for (Element child : type.children) {
			if (role.equals(child.role)) return child;
		}
		if (level < 30) {
			for (Element general : generals(type)) {
				Element found = roleMember(general, role, level + 1);
				if (found != null) return found;
			}
		}
		return null;
	}

	private Element endMember(Element type, int position, int level) {
		int count = 0;
		for (Element child : type.children) {
			if (!child.isEnd) continue;
			if (count++ == position) return child;
		}
		if (count == 0 && level < 30) {
			for (Element general : generals(type)) {
				Element found = endMember(general, position, level + 1);
				if (found != null) return found;
			}
		}
		return null;
	}

	/** True if {@code general} is {@code type} or one of its transitive generals. */
	public boolean conforms(Element type, Element general) {
		Set<Element> seen = new HashSet<>();
		List<Element> pending = new ArrayList<>();
		pending.add(type);
		while (!pending.isEmpty()) {
			Element next = pending.remove(pending.size() - 1);
			if (next == general) return true;
			if (seen.add(next)) pending.addAll(generals(next));
		}
		return false;
	}
}
