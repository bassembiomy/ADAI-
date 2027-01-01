package com.adia.sysmlv2.eval;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

import com.adia.sysmlv2.Deadline;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.resolve.Resolver;

/**
 * Evaluates KerML expressions against instances of the model. A name is resolved statically and then
 * re-bound to the redefinition that the instance actually has. Nothing is ever defaulted: a value the
 * model does not give is {@link Undetermined}.
 *
 * <p>Values are Boolean, String, {@link Quantity}, {@link Instance}, an enumeration literal Element or
 * a List of these.
 */
public final class Evaluator {
	private static final int MAX_DEPTH = 120;
	private static final int MAX_STEPS = 500_000;

	final Resolver resolver;
	final Units units;
	private final Temperatures temperatures;
	private final SameFeatures same;
	private final WholePart wholeParts = new WholePart(this);
	/** The features read since the last reset. */
	final Set<Element> touched = new HashSet<>();
	private final Operators operators = new Operators();
	private final Functions functions = new Functions(this);
	private final Map<String, Object> overrides;
	private final Map<Element, Instance> declared = new IdentityHashMap<>();
	private final Set<String> active = new HashSet<>();
	private int depth;
	private int steps;
	/** The occurrence whose own features a plain name in the overrides refers to. */
	private Instance scope;
	/** What behaviour writes; its stated values are only start values. */
	private Writes writes;
	/** Equalities the model states between features of a usage context. */
	private Bindings bindings;
	private Occurrences occurrences;
	/** The attributes whose values a design tool gives, and whether one was read since the last reset. */
	private DesignLinks design;
	boolean designRead;
	/** The element a requirement is being judged on, and whether any stated value of it was read. */
	private Instance tested;
	private boolean testedRead;
	/** The paths of the features read since the last reset, when the model asserts anything. */
	final Set<List<Element>> read = new LinkedHashSet<>();
	private final Set<List<Element>> solving = new HashSet<>();
	private final Map<List<Element>, List<Element>> competing = new HashMap<>();
	private final Map<List<Element>, Element> applying = new HashMap<>();
	/** Assertions being checked against a given value, which reading that value again must not repeat. */
	private final Set<Element> checking = new HashSet<>();
	private final Map<Element, List<Element>> redefinitions = new IdentityHashMap<>();
	/** Features whose reading is to be noticed, and whether one was read since they were set. */
	private Collection<Element> watched = List.of();
	private boolean watchedRead;

	public Evaluator(Resolver resolver, Map<String, Object> overrides) {
		this.resolver = resolver;
		this.same = new SameFeatures(resolver);
		this.units = new Units(resolver, this);
		this.temperatures = new Temperatures(resolver);
		this.overrides = overrides == null ? Map.of() : overrides;
	}

	/** The instance standing for an element as declared, nested in instances of its owners. */
	public Instance instance(Element element) {
		Instance cached = declared.get(element);
		if (cached != null) return cached;
		Instance parent = element.owner == null ? null : instance(element.owner);
		Instance result = new Instance(element, parent, "");
		declared.put(element, result);
		return result;
	}

	void testing(Instance element) {
		tested = element;
		testedRead = false;
	}

	boolean testedRead() {
		return testedRead;
	}

	/** True if two values are the same occurrence, by whatever path or alias each was reached. */
	boolean isSame(Object a, Object b) {
		if (!(a instanceof Instance left) || !(b instanceof Instance right) || left.parent == null
				|| right.parent == null) return a == b;
		List<Element> one = path(left.identity, left.parent);
		List<Element> other = path(right.identity, right.parent);
		if (one.equals(other)) return true;
		Bindings.Group group = bindings == null ? null : bindings.group(one);
		return group != null && group.paths().contains(other);
	}

	/** True if the element is, or is within, a definition that the model uses. */
	boolean isSharedContent(Element element) {
		return occurrences != null && occurrences.isUsedDefinitionContent(element);
	}

	private void noteTested(Instance from) {
		for (Instance i = from; tested != null && i != null; i = i.parent) testedRead |= i == tested;
	}

	void occurrences(Occurrences found) {
		occurrences = found;
	}

	void bindings(Bindings stated) {
		bindings = stated;
	}

	void design(DesignLinks links) {
		design = links;
	}

	void writes(Writes written) {
		writes = written;
	}

	/** Refuses a feature whose value behaviour may have changed. */
	void requireUnwritten(Element feature) {
		if (writes != null && writes.includes(feature)) {
			throw new Undetermined("'" + feature.name
					+ "' is assigned by an action, so its start value proves nothing; verify it with a measured value");
		}
	}

	/** Starts a new independent evaluation: a fresh step budget. */
	void restart() {
		steps = 0;
	}

	/** Sets the evaluated target or case. */
	void scope(Instance root) {
		scope = root;
	}

	void watch(Collection<Element> features) {
		watched = features;
		watchedRead = false;
	}

	/** The current watch, to be restored after evaluating something that sets its own. */
	Object watching() {
		return new Object[] { watched, watchedRead };
	}

	@SuppressWarnings("unchecked")
	void watching(Object saved) {
		Object[] state = (Object[]) saved;
		watched = (Collection<Element>) state[0];
		watchedRead = (Boolean) state[1];
	}

	boolean watchedRead() {
		return watchedRead;
	}

	/** True if the stated value of a quantity feature can be computed and has another dimension. */
	public boolean hasDimensionMismatch(Element feature) {
		Dimension expected = units.ofQuantityFeature(feature);
		if (expected == null) return false;
		try {
			Object value = evaluate(feature.value.expr, instance(feature.owner));
			return value instanceof Quantity q && !q.dimension().equals(expected);
		} catch (Undetermined e) {
			return false;
		}
	}

	/** The dimension the quantity of a feature has, or null if it is no quantity or a plain number. */
	public Dimension quantityDimension(Element feature) {
		Dimension dimension = units.ofQuantityFeature(feature);
		return dimension == null || dimension.isOne() ? null : dimension;
	}

	/** The dimension of the stated value of a feature, or null if it cannot be computed or has none. */
	public Dimension valueDimension(Element feature) {
		restart();
		try {
			Object value = evaluate(feature.value.expr, instance(feature.owner));
			return value instanceof Quantity q && !q.dimension().isOne() ? q.dimension() : null;
		} catch (Undetermined e) {
			return null;
		}
	}

	/** The dimension of one of a unit, or null if it cannot be computed. */
	public Dimension unitDimension(Element unit) {
		restart();
		try {
			return units.of(unit).dimension();
		} catch (Undetermined e) {
			return null;
		}
	}

	/** Evaluates a library or unit expression that depends on no instance. */
	Object constant(Expr expression, Element scope) {
		return evaluate(expression, instance(scope), Map.of());
	}

	public Object evaluate(Expr x, Instance context) {
		return evaluate(x, context, Map.of());
	}

	/** A value to compute with: nothing that was never set gets past this point. */
	Object evaluate(Expr x, Instance context, Map<Element, Object> locals) {
		return set(raw(x, context, locals));
	}

	/** The result as it is, for navigating into it or passing it on. */
	Object raw(Expr x, Instance context, Map<Element, Object> locals) {
		if (++steps > MAX_STEPS) throw new Undetermined("the evaluation is too long");
		if (depth >= MAX_DEPTH) throw new Undetermined("the recursion limit was reached");
		if (steps % 256 == 0) Deadline.check();
		depth++;
		try {
			return compute(x, context, locals);
		} finally {
			depth--;
		}
	}

	static Object set(Object value) {
		if (value instanceof Instance i && i.unset) throw new Undetermined("'" + i.element.name + "' has no value");
		if (value instanceof List<?> list) list.forEach(Evaluator::set);
		return value;
	}

	private Object compute(Expr x, Instance context, Map<Element, Object> locals) {
		return switch (x.kind) {
			case LITERAL -> literal(x);
			case NULL -> List.of();
			case NAME -> name(x.ref, context, locals);
			case CHAIN -> steps(raw(x.args.get(0), context, locals), x.ref, 0);
			case UNARY -> operators.unary(x.op, evaluate(x.args.get(0), context, locals));
			case BINARY -> binary(x, context, locals);
			case CONDITIONAL -> evaluate(x.args.get(truth(evaluate(x.args.get(0), context, locals)) ? 1 : 2), context,
					locals);
			case SEQUENCE -> sequence(x, context, locals);
			case QUANTITY -> quantity(x, context, locals);
			case INDEX -> index(x, context, locals);
			case INVOKE, ARROW -> functions.invoke(x, context, locals);
			case SELECT -> functions.select(evaluate(x.args.get(0), context, locals), x.args.get(1), context, locals);
			case COLLECT -> functions.collect(evaluate(x.args.get(0), context, locals), x.args.get(1), context, locals);
			case CLASSIFY -> classify(x, context, locals);
			case NEW -> functions.construct(x, context, locals);
			case BODY -> evaluate(result(x.body), context, locals);
			case MEASURED -> measured((DesignLinks.Use) x.value, context);
			case EXTENT, METADATA_ACCESS -> throw new Undetermined("this expression cannot be evaluated");
		};
	}

	/** The value the design tool gave, converted; anything doubtful about it gives none. */
	private Object measured(DesignLinks.Use use, Instance context) {
		designRead = true;
		DesignLinks.Link link = use.link();
		String problem = design.problem(link, context.element);
		if (problem != null) throw new Undetermined(problem);
		DesignLinks.Input input = design.input(link);
		String feature = String.valueOf(use.declaration().name);
		if (input == null) throw new Undetermined("the value of '" + feature + "' has not been read from the design");
		if (input.error() != null) {
			throw new Undetermined("the design gives no value for '" + feature + "': " + input.error());
		}
		if (!takesNumbers(use.declaration())) {
			throw new Undetermined("'" + feature + "' is not a number, which is what a design gives");
		}
		return converted(use, link, input);
	}

	/** Units that stand for a plain number. */
	private static final Set<String> NO_UNIT = Set.of("", "1", "one");

	private Quantity converted(DesignLinks.Use use, DesignLinks.Link link, DesignLinks.Input input) {
		String feature = String.valueOf(use.declaration().name);
		double number = input.value().doubleValue();
		Dimension expected = units.ofQuantityFeature(use.declaration());
		if (expected == null) {
			// A plain number has no unit to convert from: a unit of its own would change what the number means.
			if (input.unit() == null || NO_UNIT.contains(input.unit()) || input.unit().equals(link.unit())) {
				return Quantity.finite(number, Dimension.ONE);
			}
			throw new Undetermined("'" + feature + "' is a plain number, but the design gives it in the unit '"
					+ input.unit() + "'");
		}
		// Left out, the number is in coherent units; empty, the tool knows no unit and the model has to say it.
		String unitName = input.unit();
		if (unitName != null && unitName.isEmpty()) {
			unitName = link.unit();
			if (unitName == null) {
				throw new Undetermined("the design gives '" + feature + "' without a unit; state the unit of the number, "
						+ "as in '@DesignValue { name = \"" + link.name() + "\"; unit = \"mm\"; }'");
			}
		}
		if (unitName == null) return Quantity.finite(number, expected);
		Quantity value;
		Units.Scale scale = scaleNamed(unitName);
		if (scale != null) {
			value = scale.at(number);
		} else {
			Quantity unit = unitValue(unitName);
			value = Quantity.finite(number * unit.value(), unit.dimension()).as(unit.temperature());
		}
		if (!value.dimension().equals(expected)) {
			throw new Undetermined("the unit '" + unitName + "' of the design value does not fit '" + feature + "'");
		}
		return value;
	}

	/* ---- units as tools write them ---- */

	private static final Map<String, String> SPELLINGS = Map.of("deg", "°", "degC", "°C", "degF", "°F", "degC_abs",
			"°C_abs", "degF_abs", "°F_abs");
	/** The SI prefixes, and the symbols they are written before where the libraries do not name the result. */
	private static final Map<String, Double> PREFIXES = Map.ofEntries(Map.entry("G", 1e9), Map.entry("M", 1e6),
			Map.entry("k", 1e3), Map.entry("h", 1e2), Map.entry("d", 1e-1), Map.entry("c", 1e-2), Map.entry("m", 1e-3),
			Map.entry("μ", 1e-6), Map.entry("µ", 1e-6), Map.entry("u", 1e-6), Map.entry("n", 1e-9));
	private static final Set<String> PREFIXED = Set.of("m", "g", "s", "A", "K", "mol", "Pa", "N", "J", "W", "V", "Hz",
			"C", "F", "H", "T", "Wb", "S", "L", "Ω");
	private static final Pattern FACTOR = Pattern.compile("([^*/^()]+?)(?:\\^(-?\\d{1,2}))?");

	private Units.Scale scaleNamed(String name) {
		try {
			Element named = unitNamed(SPELLINGS.getOrDefault(name, name));
			return units.isScale(named) ? units.scale(named) : null;
		} catch (Undetermined e) {
			return null;
		}
	}

	/**
	 * The size of a unit in coherent units: one the libraries name, or a product of powers of them over at
	 * most one quotient, such as kg/m³, N*m or W/(m*K).
	 */
	private Quantity unitValue(String written) {
		try {
			return simpleUnit(written);
		} catch (Undetermined unnamed) {
			String text = written.replace("²", "^2").replace("³", "^3").replace("·", "*").replace("⋅", "*")
					.replace(" ", "");
			String[] parts = text.split("/", -1);
			if (parts.length > 2) throw unnamed;
			Quantity result = product(parts[0], unnamed);
			if (parts.length == 1) return result;
			String below = parts[1];
			if (below.startsWith("(") && below.endsWith(")")) below = below.substring(1, below.length() - 1);
			// Without brackets it is not said what a further factor belongs to.
			else if (below.contains("*")) throw unnamed;
			Quantity divisor = product(below, unnamed);
			return Quantity.finite(result.value() / divisor.value(), result.dimension().times(divisor.dimension(), -1));
		}
	}

	private Quantity product(String text, Undetermined unnamed) {
		Quantity result = Quantity.of(1);
		for (String factor : text.split("\\*", -1)) {
			Matcher m = FACTOR.matcher(factor);
			if (!m.matches()) throw unnamed;
			Quantity unit = simpleUnit(m.group(1));
			int power = m.group(2) == null ? 1 : Integer.parseInt(m.group(2));
			result = Quantity.finite(result.value() * Math.pow(unit.value(), power),
					result.dimension().times(unit.dimension(), power));
		}
		return result;
	}

	private static Quantity times(double factor, Quantity unit) {
		return Quantity.finite(factor * unit.value(), unit.dimension());
	}

	private Quantity simpleUnit(String written) {
		Element named;
		try {
			named = unitNamed(SPELLINGS.getOrDefault(written, written));
		} catch (Undetermined unnamed) {
			// The tonne is not among the library's units.
			if (written.equals("t")) return times(1e3, simpleUnit("kg"));
			Double factor = written.isEmpty() ? null : PREFIXES.get(written.substring(0, 1));
			if (factor == null || !PREFIXED.contains(written.substring(1))) throw unnamed;
			return times(factor, simpleUnit(written.substring(1)));
		}
		if (units.isScale(named)) throw new Undetermined("unknown unit '" + written + "'");
		Quantity unit = units.of(named);
		return new Quantity(unit.value(), unit.dimension(), kindOf(named));
	}

	private boolean takesNumbers(Element feature) {
		for (String type : new String[] { "ScalarValues::Boolean", "ScalarValues::String" }) {
			Element other = resolver.find(type);
			if (other != null && resolver.conforms(feature, other)) return false;
		}
		return resolver.closure(feature).stream().noneMatch(e -> e.metaclass.equals("EnumerationDefinition"));
	}

	/** The unit of a link, or the coherent one of the attribute; null for a plain number. */
	String unitOf(Element feature, DesignLinks.Link link) {
		if (link.unit() != null) return link.unit();
		Dimension dimension = units.ofQuantityFeature(feature);
		return dimension == null || dimension.isOne() ? null : dimension.inBaseUnits();
	}

	/** A quantity as a number in a unit, or null if it is not of that unit's kind. */
	Double inUnit(Quantity quantity, Element feature, String unitName) {
		Dimension dimension = units.ofQuantityFeature(feature);
		if (unitName == null) return quantity.dimension().isOne() ? quantity.value() : null;
		if (dimension != null && unitName.equals(dimension.inBaseUnits())) {
			return quantity.dimension().equals(dimension) ? quantity.value() : null;
		}
		Units.Scale scale = scaleNamed(unitName);
		if (scale != null) {
			return quantity.dimension().equals(scale.step().dimension())
					? (quantity.value() - scale.zero()) / scale.step().value() : null;
		}
		Quantity unit = unitValue(unitName);
		return quantity.dimension().equals(unit.dimension()) ? quantity.value() / unit.value() : null;
	}

	/** The declarations that give a feature of an occurrence its value from the design. */
	private List<Element> fromDesign(Element feature, Instance owner) {
		if (design == null) return List.of();
		return valueSources(feature, owner.element).stream()
				.filter(source -> source.value.expr.kind == Expr.Kind.MEASURED).toList();
	}

	private static Expr result(Element body) {
		if (body.expression == null) throw new Undetermined("an expression body has no result");
		return body.expression;
	}

	private static Object literal(Expr x) {
		if (x.value instanceof Long n) return Quantity.of(n);
		if (x.value instanceof Double d) return Quantity.of(d);
		if (x.value == null) throw new Undetermined("'*' has no value");
		return x.value;
	}

	static boolean truth(Object value) {
		if (value instanceof Boolean b) return b;
		if (value instanceof List<?> list && list.size() == 1) return truth(list.get(0));
		throw new Undetermined("a condition is not Boolean");
	}

	/* ---- names and features ---- */

	private Object name(Ref ref, Instance context, Map<Element, Object> locals) {
		Element first = stepTarget(ref, 0);
		Object value = lookup(first, ref, context, locals);
		return steps(value, ref, stepEnd(ref, 0) + 1);
	}

	/** Applies the feature chain steps of a reference from segment {@code from} to a value. */
	private Object steps(Object value, Ref ref, int from) {
		for (int i = from; i < ref.segments.size(); i = stepEnd(ref, i) + 1) {
			value = member(value, stepTarget(ref, i));
		}
		return value;
	}

	static int stepEnd(Ref ref, int start) {
		int i = start;
		while (i + 1 < ref.segments.size() && !ref.segments.get(i + 1).chained) i++;
		return i;
	}

	static Element stepTarget(Ref ref, int start) {
		Element target = ref.segments.get(stepEnd(ref, start)).target;
		if (target == null) throw new Undetermined("'" + ref.text + "' is not resolved");
		return target;
	}

	Object member(Object value, Element feature) {
		if (value instanceof List<?> list) {
			List<Object> result = new ArrayList<>();
			for (Object item : list) add(result, member(item, feature));
			return result;
		}
		if (!(value instanceof Instance instance)) {
			throw new Undetermined("'" + feature.name + "' cannot be selected from a plain value");
		}
		return feature(effective(instance.element, feature), instance);
	}

	static void add(List<Object> into, Object value) {
		if (value instanceof List<?> list) into.addAll(list);
		else into.add(value);
		if (into.size() > 100_000) throw new Undetermined("a sequence is too long");
	}

	private Object lookup(Element target, Ref ref, Instance context, Map<Element, Object> locals) {
		for (Map.Entry<Element, Object> local : locals.entrySet()) {
			if (local.getKey() == target) return local.getValue();
		}
		if (units.isUnit(target)) return units.of(target);
		if (units.isScale(target)) return units.scale(target);
		if (target.isLibrary && "pi".equals(target.name)) return Quantity.of(Math.PI);
		if (target.metaclass.equals("EnumerationUsage") && target.owner != null
				&& target.owner.metaclass.equals("EnumerationDefinition")) {
			return target.value == null ? target : evaluate(target.value.expr, instance(target), Map.of());
		}
		if (!target.isFeature()) throw new Undetermined("'" + ref.text + "' is not a value");
		Element owner = target.owner;
		if (owner != null && !owner.isNamespaceOnly() && ref.segments.get(0).target == target) {
			for (Instance i = context; i != null; i = i.parent) {
				if (i.element.isNamespaceOnly()) break;
				if (i.element == owner || resolver.conforms(i.element, owner)) {
					return feature(effective(i.element, target), i);
				}
			}
		}
		if (owner != null && isSharedContent(owner)) {
			return inEveryUse(target);
		}
		return feature(target, owner == null ? instance(target) : holder(owner));
	}

	/** The occurrence a usage named from outside stands for, the values given on the way followed. */
	private Instance holder(Element element) {
		if (element.owner == null || element.isNamespaceOnly() || !element.isFeature()) return instance(element);
		Instance outer = holder(element.owner);
		return outer == instance(element.owner) && valued(element) == null ? instance(element)
				: step(outer, element);
	}

	/** A member of a definition named from outside it has a value only if every use agrees on it. */
	private Object inEveryUse(Element target) {
		List<Object> values = new ArrayList<>();
		for (Object context : occurrences.of(target.owner)) {
			if (context instanceof Undetermined unknown) throw unknown;
			values.add(member(context, target));
		}
		if (values.size() == 1) return values.get(0);
		return agreed(target, values);
	}

	/** The value on which the last step of a chain such as a.b.f is selected. */
	Object receiver(Ref ref, Instance context, Map<Element, Object> locals) {
		int last = ref.segments.size() - 1;
		while (last > 0 && !ref.segments.get(last).chained) last--;
		Object value = lookup(stepTarget(ref, 0), ref, context, locals);
		for (int i = stepEnd(ref, 0) + 1; i < last; i = stepEnd(ref, i) + 1) value = member(value, stepTarget(ref, i));
		return value;
	}

	/**
	 * The redefinition of a feature that applies within an element, or the feature itself. Every
	 * branch of the element's types is searched; the one place that decides which declaration applies.
	 */
	Element effective(Element within, Element feature) {
		List<Element> key = List.of(within, feature);
		Element known = applying.get(key);
		if (known != null) return known;
		List<Element> found = new ArrayList<>();
		List<Element> named = new ArrayList<>(2);
		Set<Element> originals = same.of(Set.of(within), feature);
		// Whatever redefines a single-valued feature is that feature, under whatever name.
		boolean several = originals.size() > 1 || Resolver.single(originals);
		for (Element type : resolver.closure(within)) {
			for (Element child : type.children) {
				if (!child.isFeature()) continue;
				boolean namesake = feature.name != null && feature.name.equals(child.name) && !"variant".equals(child.role);
				if (namesake && type != within) named.add(child);
				if (several ? originals.stream().anyMatch(o -> resolver.redefinesOrIs(child, o))
						: resolver.redefinesOrIs(child, feature)
								|| namesake && !Collections.disjoint(resolver.origins(child), originals)) found.add(child);
			}
		}
		if (!found.isEmpty()) requireOneMeaning(within, named);
		List<Element> best = resolver.mostSpecific(found);
		Element result = best.isEmpty() ? feature : best.get(0);
		// Declarations none of which takes the place of another all hold, so they are one member.
		if (best.size() > 1) {
			result = resolver.compose(within, best);
			if (result == null) {
				throw new Undetermined("'" + feature.name + "' is inherited with different multiplicities");
			}
		}
		applying.put(key, result);
		return result;
	}

	/** A name inherited for two features that have nothing in common does not say which is meant. */
	private void requireOneMeaning(Element within, List<Element> named) {
		if (named.size() < 2 || within.index != null && within.index.containsKey(named.get(0).name)) return;
		List<Element> meant = resolver.unredefined(named);
		Set<Element> first = resolver.origins(meant.get(0));
		for (Element other : meant) {
			if (Collections.disjoint(first, resolver.origins(other))) {
				throw new Undetermined("'" + other.name + "' is ambiguous: " + names(meant)
						+ " declare unrelated features of that name");
			}
		}
	}

	private static String names(List<Element> declarations) {
		return declarations.stream().map(e -> "'" + (e.owner == null ? e.name : e.owner.name) + "'")
				.distinct().collect(Collectors.joining(" and "));
	}

	/**
	 * The redefinitions that state the value of a feature of an occurrence. There are several when
	 * none of them overrides the others, and then all of them hold.
	 */
	private List<Element> valueSources(Element feature, Element within) {
		Set<Element> originals = same.of(Set.of(within), feature);
		List<Element> found = new ArrayList<>();
		for (Element original : originals) {
			found.addAll(competing.computeIfAbsent(List.of(within, original), k -> competing(within, original)));
		}
		// Where several features are one, what any of them held before still holds unless overridden.
		if (found.isEmpty() || originals.size() > 1) found.addAll(nearestValued(feature));
		return resolver.mostSpecific(found);
	}

	private List<Element> competing(Element within, Element root) {
		return resolver.mostSpecific(redefinitions.computeIfAbsent(within, this::valuedRedefinitions).stream()
				.filter(child -> child != root && resolver.redefinesOrIs(child, root)).toList());
	}

	/** The redefinitions with a value among the features of an element and of its generals. */
	private List<Element> valuedRedefinitions(Element within) {
		List<Element> found = new ArrayList<>();
		for (Element type : resolver.closure(within)) {
			for (Element child : type.children) {
				if (child.isFeature() && child.value != null && !resolver.redefinedFeatures(child).isEmpty()) found.add(child);
			}
		}
		return found;
	}

	/** Applies a calculation of an occurrence to values given by position. */
	Object apply(Element function, List<Object> values, Instance owner) {
		return functions.apply(function, values, owner);
	}

	/**
	 * The occurrence a bare alias such as {@code part q :> v.engine} is another name for. The alias
	 * states nothing, so reading it is reading that one.
	 */
	private Instance standsFor(Instance owner) {
		// What is within an alias is within what it is another name for.
		if (owner.parent != null) {
			Instance outer = standsFor(owner.parent);
			if (outer != owner.parent && !owner.identity.isNamespaceOnly()) {
				Instance within = step(outer, effective(outer.element, owner.identity));
				return within == owner ? owner : within;
			}
		}
		return aliased(owner);
	}

	private Instance aliased(Instance owner) {
		Element alias = owner.identity;
		if (bindings == null || bindings.isEmpty() || owner.parent == null || alias.isNamespaceOnly()
				|| !alias.isFeature() || !alias.types.isEmpty() || !alias.children.stream().noneMatch(Element::isFeature)
				|| !alias.redefines.isEmpty() || alias.specializes.size() + alias.references.size() != 1
				|| valued(alias) != null) return owner;
		List<Element> path = path(alias, owner.parent);
		Bindings.Group group = bindings.group(path);
		if (group == null) return owner;
		for (List<Element> other : group.paths()) {
			if (other.equals(path)) continue;
			Member named = member(other);
			if (Occurrences.isOccurrence(named.feature())
					&& feature(named.feature(), named.owner()) instanceof Instance value) return value;
		}
		return owner;
	}

	Object feature(Element feature, Instance owner) {
		Instance named = standsFor(owner);
		if (named != owner) return feature(effective(named.element, Bindings.canonical(resolver, feature)), named);
		String path = owner.path.isEmpty() ? String.valueOf(feature.name) : owner.path + "." + feature.name;
		touched.add(feature);
		String hidden = design == null ? null : design.hides(feature, owner.element);
		if (hidden != null) throw new Undetermined(hidden);
		if (bindings != null && bindings.hasAssertions()) read.add(path(feature, owner));
		if (!watchedRead) watchedRead = watched.stream().anyMatch(w -> resolver.redefinesOrIs(feature, w));
		Object override = override(feature, owner, path);
		if (override != null) return override;
		noteTested(owner);
		for (Map.Entry<Element, Object> bound : owner.bound.entrySet()) {
			if (bound.getKey() == feature || resolver.redefinesOrIs(feature, bound.getKey())
					|| resolver.redefinesOrIs(bound.getKey(), feature)) {
				if (bound.getValue() instanceof Undetermined unknown) throw unknown;
				// A value handed in cannot take the place of the design's.
				List<Element> linked = fromDesign(feature, owner);
				if (linked.isEmpty()) return bound.getValue();
				List<Object> both = new ArrayList<>(List.of(bound.getValue()));
				for (Element source : linked) both.add(statedValue(feature, source, owner, path));
				return agreed(feature, both);
			}
		}
		if (bindings != null && !bindings.isEmpty()) {
			Object shared = shared(feature, owner);
			if (shared != null) return counted(feature, checked(feature, shared));
		}
		requireUnwritten(feature);
		if (feature.isVariation) requireChosen(feature);
		String key = System.identityHashCode(feature) + ":" + System.identityHashCode(owner);
		if (!active.add(key)) throw new Undetermined("'" + feature.name + "' is defined in terms of itself");
		try {
			List<Element> sources = valueSources(feature, owner.element);
			if (!sources.isEmpty()) {
				List<Object> values = new ArrayList<>(sources.size());
				for (Element source : sources) values.add(statedValue(feature, source, owner, path));
				return counted(feature, checked(feature, values.size() == 1 ? values.get(0) : agreed(feature, values)));
			}
			requireChosen(feature);
			return unvalued(feature, owner, path);
		} catch (Undetermined e) {
			throw e.named("return".equals(feature.role) ? feature.owner.name : feature.name);
		} finally {
			active.remove(key);
		}
	}

	/** The occurrence among an occurrence's owners that states something, or null. */
	private Instance contextOf(Element statement, Instance within) {
		for (Instance i = within; i != null; i = i.parent) {
			if (i.element == statement.owner || resolver.conforms(i.element, statement.owner)) return i;
		}
		return statement.owner.isNamespaceOnly() ? instance(statement.owner) : null;
	}

	/** True if an assertion can be shown to hold in an occurrence. */
	boolean holds(Element assertion, Instance context) {
		if (context == null || assertion.expression == null) return false;
		// Whoever is already checking it sees the outcome; the value read for that is the same.
		if (!checking.add(assertion)) return true;
		try {
			return aside(() -> truth(evaluate(assertion.expression, new Instance(assertion, context, context.path)))
					!= assertion.isNegated);
		} catch (Undetermined e) {
			return false;
		} finally {
			checking.remove(assertion);
		}
	}

	/**
	 * Runs a check of a value against what is stated about it. The check reads what is being read
	 * right now, which is not a definition in terms of itself; the caller guards against repeating it.
	 */
	<T> T aside(Supplier<T> check) {
		List<String> reading = List.copyOf(active);
		List<List<Element>> paths = List.copyOf(solving);
		active.clear();
		solving.clear();
		try {
			return check.get();
		} finally {
			active.addAll(reading);
			solving.addAll(paths);
		}
	}

	/** True for a binding whose ends outside a path state nothing, so that they merely show what is within it. */
	private boolean onlyRefers(Element statement, List<Element> within) {
		if (!statement.metaclass.startsWith("BindingConnector")) return false;
		// Under any other name of the same feature is within it too.
		Bindings.Group same = bindings.group(within);
		List<List<Element>> names = same == null ? List.of(within) : same.paths();
		for (List<Element> end : bindings.namedBy(statement)) {
			// The statement is also collected for other contexts it holds in, which do not matter here.
			if (names.stream().anyMatch(n -> isWithin(end, n)) || end.get(0) != within.get(0)) continue;
			Bindings.Group group = bindings.group(end);
			if (group == null) continue;
			if (!group.required().isEmpty()) return false;
			for (List<Element> other : group.paths()) {
				if (names.stream().anyMatch(n -> isWithin(other, n))) continue;
				Member member = member(other);
				if (!valueSources(member.feature(), member.owner().element).isEmpty() || isComputed(member.feature())
						|| writes != null && writes.includes(member.feature())
						|| member.feature().children.stream().anyMatch(Element::isFeature)) return false;
			}
		}
		return true;
	}

	private static boolean isWithin(List<Element> path, List<Element> outer) {
		return path.size() > outer.size() && path.subList(0, outer.size()).equals(outer);
	}

	/** The value one source states for a feature of an occurrence, checked against the rest it states. */
	Object statedValue(Element feature, Element source, Instance owner, String path) {
		Element variant = chosenVariant(feature, source);
		Object value;
		if (variant == null) value = raw(source.value.expr, owner, Map.of());
		else if (variant.value != null) value = raw(variant.value.expr, instance(variant), Map.of());
		else value = variant(feature, variant, owner, path);
		wholeParts.check(feature, owner, path, value);
		return value;
	}

	/** True if two values that the model states for the same feature are the same. */
	boolean agree(Object a, Object b) {
		if (a instanceof List<?> one && b instanceof List<?> other) {
			if (one.size() != other.size()) return false;
			for (int i = 0; i < one.size(); i++) {
				if (!agree(one.get(i), other.get(i))) return false;
			}
			return true;
		}
		if (a instanceof Instance || b instanceof Instance) return isSame(a, b);
		return truth(operators.binary("==", a, b));
	}

	/**
	 * A binding or assertion from outside an occurrence's own types that speaks about a feature
	 * within it, or null.
	 */
	Element statementAbout(Element feature, Instance owner, Set<Element> own) {
		if (bindings == null) return null;
		List<Element> path = path(feature, owner);
		for (Element statement : bindings.statementsWithin(path, own)) {
			if (statement.metaclass.equals("AssertConstraintUsage") ? !holds(statement, contextOf(statement, owner))
					: !onlyRefers(statement, path)) return statement;
		}
		// Another name for the same feature may state values of its own.
		Bindings.Group group = bindings.group(path);
		if (group != null) {
			for (List<Element> other : group.paths()) {
				Element alias = other.get(other.size() - 1);
				if (!other.equals(path) && !own.contains(alias) && alias.children.stream().anyMatch(Element::isFeature)) {
					return alias;
				}
			}
		}
		return null;
	}

	/**
	 * The variant a value chooses for a feature of its variation, or null. A name in a feature value
	 * may reach the variant through the redefining feature itself, so it is not evaluated as a member.
	 */
	private Element chosenVariant(Element feature, Element source) {
		Expr x = source.value.expr;
		Element variant = x.kind == Expr.Kind.NAME ? x.ref.target : null;
		boolean chosen = variant != null && "variant".equals(variant.role) && variant.owner.isVariation
				&& variant.references.isEmpty()
				&& (resolver.redefinesOrIs(feature, variant.owner) || resolver.conforms(feature, variant.owner));
		return chosen ? variant : null;
	}

	/** The feature as the occurrence its chosen variant describes. */
	private Instance variant(Element feature, Element variant, Instance owner, String path) {
		if (bindings != null && bindings.statesWithin(variant)) {
			throw new Undetermined("'" + variant.name + "', chosen for '" + feature.name
					+ "', states bindings or assertions that are not followed");
		}
		Instance result = new Instance(variant, owner, path);
		result.identity = feature;
		return result;
	}

	/** The occurrence one step of a path leads to from another. */
	private Instance step(Instance current, Element step) {
		String path = current.path.isEmpty() ? String.valueOf(step.name) : current.path + "." + step.name;
		if (valued(step) == null) {
			requireChosen(step);
			return new Instance(step, current, path);
		}
		if (feature(step, current) instanceof Instance value) return value;
		throw new Undetermined("'" + step.name + "' does not stand for one occurrence");
	}

	/** A feature that is, subsets or is typed by a variation says nothing until a variant is chosen. */
	private void requireChosen(Element feature) {
		// An inherited default does not choose a variant of a variation declared here.
		if (feature.value != null || !feature.isVariation && valued(feature) != null) return;
		Set<Element> closure = resolver.closure(feature);
		// What it subsets may have been given its value, and with that its choice.
		if (!feature.isVariation && closure.stream().anyMatch(e -> e.value != null && e.isFeature())) return;
		if (closure.stream().anyMatch(e -> e.isVariation)
				&& closure.stream().noneMatch(e -> "variant".equals(e.role))) {
			throw new Undetermined("'" + feature.name + "' is a variation and no variant is chosen");
		}
	}

	/** A value must agree with the number of values the feature is declared to have. */
	private Object counted(Element feature, Object value) {
		if (feature.multiplicity == null) return value;
		int count = value instanceof List<?> list ? list.size() : 1;
		Long lower = bound(feature, true);
		Long upper = bound(feature, false);
		if (lower != null && count < lower || upper != null && count > upper) {
			throw new Undetermined("'" + feature.name + "' has " + count + " value(s) but is declared with ["
					+ feature.multiplicity.text + "]");
		}
		return value;
	}

	/* ---- bound features ---- */

	/** A feature of one occurrence together with the path that identifies it. */
	private record Member(Element feature, Instance owner) {
	}

	/** The path of features that identifies a feature of an occurrence. */
	private List<Element> path(Element feature, Instance owner) {
		List<Element> path = new ArrayList<>();
		for (Instance i = owner; i != null; i = i.parent) {
			if (i.identity.owner != null && !i.identity.isNamespaceOnly()) {
				path.add(Bindings.canonical(resolver, i.identity));
			}
		}
		Collections.reverse(path);
		path.add(Bindings.canonical(resolver, feature));
		return same.path(path);
	}

	/**
	 * The value a feature shares with the features bound to it, or null when nothing but its own
	 * value matters.
	 */
	private Object shared(Element feature, Instance owner) {
		List<Element> path = path(feature, owner);
		String reason = bindings.unknown(path);
		if (reason != null) throw new Undetermined(reason);
		Bindings.Group group = bindings.group(path);
		if (group == null) return null;
		if (bindings.hasAssertions()) read.addAll(group.paths());
		if (!solving.add(path)) throw new Undetermined("'" + feature.name + "' is defined in terms of itself", true);
		List<List<Element>> added = new ArrayList<>();
		for (List<Element> other : group.paths()) {
			if (solving.add(other)) added.add(other);
		}
		try {
			return solve(feature, group, path);
		} finally {
			solving.remove(path);
			added.forEach(solving::remove);
		}
	}

	private Object solve(Element asked, Bindings.Group group, List<Element> askedPath) {
		List<Member> members = new ArrayList<>();
		for (List<Element> path : group.paths()) members.add(path.equals(askedPath) ? null : member(path));
		List<Object> measured = new ArrayList<>();
		for (Member m : members) {
			if (m == null) continue;
			String dotted = m.owner().path.isEmpty() ? String.valueOf(m.feature().name)
					: m.owner().path + "." + m.feature().name;
			Object value = override(m.feature(), m.owner(), dotted);
			touched.add(m.feature());
			if (value != null) measured.add(value);
		}
		if (!measured.isEmpty()) {
			// What the design gives is not replaced by a result for another name of the same value.
			for (Member m : members) {
				Member one = m == null ? member(askedPath) : m;
				for (Element source : fromDesign(one.feature(), one.owner())) {
					measured.add(statedValue(one.feature(), source, one.owner(), one.owner().path));
				}
			}
			return agreed(asked, measured);
		}

		List<Element> unsourced = new ArrayList<>();
		List<Object> fixed = new ArrayList<>();
		List<Object> fallback = new ArrayList<>();
		for (int i = 0; i < members.size(); i++) {
			Member m = members.get(i);
			Element feature = m == null ? asked : m.feature();
			requireUnwritten(feature);
			if (feature.isLibrary) throw computed(asked);
			Instance owner = m == null ? member(askedPath).owner() : m.owner();
			// An alias states what it stands for states, which is read there.
			if (m != null && standsFor(owner) != owner) continue;
			List<Element> sources = valueSources(feature, owner.element);
			if (sources.isEmpty() && isComputed(feature)) throw computed(asked);
			if (sources.isEmpty()) unsourced.add(feature);
			// Values stated independently of each other must agree before any of them overrides a default.
			List<Object> stated = new ArrayList<>(sources.size());
			boolean binding = false;
			for (Element source : sources) {
				try {
					stated.add(set(statedValue(feature, source, owner, owner.path)));
					binding |= !source.value.kind.equals("default");
				} catch (Undetermined e) {
					Expr x = source.value.expr;
					if (!e.cycle || x.kind != Expr.Kind.NAME && x.kind != Expr.Kind.CHAIN) throw e;
				}
			}
			if (!stated.isEmpty()) (binding ? fixed : fallback).add(stated.size() == 1 ? stated.get(0) : agreed(asked, stated));
		}
		List<Object> during = new ArrayList<>();
		for (Bindings.Required required : group.required()) {
			Instance context = null;
			for (Element element : required.context()) {
				context = new Instance(element, context == null ? instance(element.owner) : context,
						context == null || context.path.isEmpty() ? String.valueOf(element.name)
								: context.path + "." + element.name);
			}
			if (context == null) context = instance(askedPath.get(0).owner);
			contribute(required.expression(), context, required.portion() ? during : fixed);
		}
		Object result = !fixed.isEmpty() ? agreed(asked, fixed) : fallback.isEmpty() ? null : agreed(asked, fallback);
		// A value bound to a variation chooses for it; without any, the variation stays open.
		if (result == null) unsourced.forEach(this::requireChosen);
		if (during.isEmpty()) return result;
		if (result != null) during.add(0, result);
		if (result == null || agreed(asked, during) == null) {
			throw new Undetermined("'" + asked.name + "' is only given a value during part of the occurrence");
		}
		return result;
	}

	/** Adds the value of one source; an expression that only names a member of the group adds none. */
	private void contribute(Expr expression, Instance context, List<Object> into) {
		try {
			into.add(evaluate(expression, context));
		} catch (Undetermined e) {
			if (!e.cycle || expression.kind != Expr.Kind.NAME && expression.kind != Expr.Kind.CHAIN) throw e;
		}
	}

	private Object agreed(Element asked, List<Object> values) {
		Object first = values.get(0);
		for (Object other : values) {
			if (other != first && !truth(operators.binary("==", first, other))) {
				throw new Undetermined("'" + asked.name + "' is given different values by the model's equalities");
			}
		}
		return first;
	}

	private static Undetermined computed(Element asked) {
		return new Undetermined("'" + asked.name + "' is bound to a value that behaviour computes");
	}

	/** An output or result without a stated value gets it from executing its behaviour. */
	private static boolean isComputed(Element feature) {
		boolean output = "return".equals(feature.role) || "out".equals(feature.direction)
				|| "inout".equals(feature.direction);
		Element owner = feature.owner;
		return output && owner != null && (owner.metaclass.contains("Action") || owner.metaclass.contains("Calculation")
				|| owner.metaclass.contains("Case") || owner.metaclass.contains("State"));
	}

	/** The occurrence that owns what stands at the end of a path of features. */
	Instance occurrence(List<Element> path) {
		Instance current = instance(path.get(0).owner);
		for (int i = 0; i < path.size(); i++) {
			Element step = i == 0 ? path.get(0) : effective(current.element, path.get(i));
			current = step(current, step);
		}
		return current;
	}

	/** The occurrence a path of features leads to. */
	private Member member(List<Element> path) {
		Instance current = path.size() == 1 ? instance(path.get(0).owner)
				: occurrence(path.subList(0, path.size() - 1));
		Element last = path.size() == 1 ? path.get(0) : effective(current.element, path.get(path.size() - 1));
		return new Member(last, current);
	}

	List<Element> originals(Element feature) {
		return same.originals(feature);
	}

	/** The value of a feature that may take it from several declarations, which then have to agree. */
	Object statedValues(Element feature, Instance owner, String path) {
		List<Object> values = new ArrayList<>(1);
		for (Element source : nearestValued(feature)) values.add(statedValue(feature, source, owner, path));
		return values.size() == 1 ? values.get(0) : agreed(feature, values);
	}

	/** One of the declarations that state a feature's value, or null if none does. */
	Element valued(Element feature) {
		List<Element> found = nearestValued(feature);
		return found.isEmpty() ? null : found.get(0);
	}

	/** The feature, or along each line of redefinition the nearest one that states a value. */
	private List<Element> nearestValued(Element feature) {
		if (feature.value != null) return List.of(feature);
		List<Element> found = new ArrayList<>();
		List<Element> pending = new ArrayList<>(List.of(feature));
		Set<Element> seen = new HashSet<>();
		for (int i = 0; i < pending.size(); i++) {
			Element next = pending.get(i);
			if (!seen.add(next)) continue;
			if (next.value != null) found.add(next);
			else pending.addAll(resolver.redefinedFeatures(next));
			if (pending.size() > 1000) {
				throw new Undetermined("the redefinitions of '" + feature.name + "' are too many to follow");
			}
		}
		return resolver.mostSpecific(found);
	}

	private Object checked(Element feature, Object value) {
		if (value instanceof Quantity q) {
			Dimension expected = units.ofQuantityFeature(feature);
			if (expected != null && !q.dimension().isOne() && !expected.equals(q.dimension())) {
				throw new Undetermined("the value of '" + feature.name + "' has the wrong dimension");
			}
			return temperature(feature, q);
		}
		return value;
	}

	private Quantity temperature(Element feature, Quantity q) {
		if (!temperatures.isAbsoluteFeature(feature)) return q;
		if (q.temperature() == Quantity.Temperature.DIFFERENCE) {
			throw new Undetermined("'" + feature.name + "' is a temperature and is given a temperature difference; "
					+ "use '°C_abs' or '°F_abs'");
		}
		return q.as(Quantity.Temperature.ABSOLUTE);
	}

	/** Nothing says which element an unbound subject, actor or stakeholder of a used type is. */
	private void requireClaimed(Element feature) {
		boolean role = "subject".equals(feature.role) || "actor".equals(feature.role)
				|| "stakeholder".equals(feature.role);
		if (!role || occurrences == null || !feature.specializes.isEmpty() || !feature.references.isEmpty()
				|| feature.children.stream().anyMatch(Element::isFeature)) return;
		if (!occurrences.ofUses(occurrences.typesOf(feature)).isEmpty()) {
			throw new Undetermined("nothing says which element '" + feature.name + "' is");
		}
	}

	private Object unvalued(Element feature, Instance owner, String path) {
		requireClaimed(feature);
		if (LibraryQuantity.is(resolver, feature)) throw new Undetermined(LibraryQuantity.message(feature));
		Long upper = bound(feature, false);
		if (feature.multiplicity != null && (upper == null || upper != 1)) return collection(feature, owner, upper);
		boolean data = feature.metaclass.equals("AttributeUsage") || feature.metaclass.equals("ReferenceUsage")
				|| feature.metaclass.equals("Feature");
		if (data && !structured(feature, 0)) throw new Undetermined("'" + feature.name + "' has no value");
		return new Instance(feature, owner, path, data || feature.isReference);
	}

	/** A many-valued feature holds the features that subset it, or else a fixed number of parts. */
	private Object collection(Element feature, Instance owner, Long upper) {
		List<Object> result = new ArrayList<>();
		Set<Element> seen = new HashSet<>();
		List<Element> types = new ArrayList<>();
		types.add(owner.element);
		boolean subsetted = false;
		Set<Element> counted = new HashSet<>();
		for (int i = 0; i < types.size(); i++) {
			Element type = types.get(i);
			if (type.isLibrary || !seen.add(type)) continue;
			types.addAll(resolver.generals(type));
			for (Element child : type.children) {
				boolean subsets = child != feature && child.specializes.stream().anyMatch(r -> r.target != null
						&& resolver.redefinesOrIs(feature, r.target));
				if (!subsets) continue;
				subsetted = true;
				Element applies = effective(owner.element, child);
				if (counted.add(applies)) add(result, feature(applies, owner));
			}
		}
		Long lower = bound(feature, true);
		if (subsetted) {
			if (lower == null || result.size() >= lower) return result;
			// Members the model does not name still exist when their number is fixed.
			if (!lower.equals(upper) || upper > 1000 || feature.metaclass.equals("AttributeUsage")) {
				throw new Undetermined("not all members of '" + feature.name + "' are known");
			}
			while (result.size() < upper) result.add(new Instance(feature, owner, owner.path));
			return result;
		}
		if (upper == null || lower == null || !lower.equals(upper) || upper > 1000
				|| feature.metaclass.equals("AttributeUsage")) {
			throw new Undetermined("the content of '" + feature.name + "' is not known");
		}
		for (int i = 0; i < upper; i++) result.add(new Instance(feature, owner, owner.path, feature.isReference));
		return result;
	}

	private static Long bound(Element feature, boolean lower) {
		if (feature.multiplicity == null) return null;
		Expr x = lower && feature.multiplicity.lower != null ? feature.multiplicity.lower : feature.multiplicity.upper;
		return x.value instanceof Long n ? n : null;
	}

	private boolean structured(Element element, int level) {
		if (level > 10) return false;
		for (Element child : element.children) {
			if (child.isFeature() && !child.metaclass.startsWith("Metadata")) return true;
		}
		for (Element general : resolver.generals(element)) {
			if (!general.isLibrary && (general.metaclass.equals("PartDefinition") || structured(general, level + 1))) {
				return true;
			}
		}
		return false;
	}

	/* ---- overrides ---- */

	/**
	 * A value measured outside belongs to exactly one feature: named by element id, qualified name or
	 * dotted path, or by its plain name only when the evaluated target or case itself has it.
	 */
	private Object override(Element feature, Instance owner, String path) {
		if (overrides.isEmpty()) return null;
		String key = null;
		if (overrides.containsKey(feature.id)) key = feature.id;
		else if (feature.qualifiedName != null && overrides.containsKey(feature.qualifiedName)) {
			key = feature.qualifiedName;
		} else if (path.indexOf('.') > 0 && overrides.containsKey(path)) key = path;
		else if (owner == scope && feature.name != null && overrides.containsKey(feature.name)) key = feature.name;
		if (key == null || !fromDesign(feature, owner).isEmpty()) return null;
		Object raw = overrides.get(key);
		if (raw == null) throw new Undetermined("the value given for '" + feature.name + "' is empty");
		Object value = external(raw, feature);
		return value instanceof Quantity q ? temperature(feature, q) : value;
	}

	/** A plain number is already in coherent units; {value, unit} is converted. */
	private Object external(Object raw, Element feature) {
		if (raw instanceof Boolean || raw instanceof String) return raw;
		if (raw instanceof Number n) {
			Element logical = resolver.find("ScalarValues::Boolean");
			if (logical != null && resolver.conforms(feature, logical)) {
				// Simulations report a flag as 1 or 0; anything between (a mean) is neither true nor false.
				if (n.doubleValue() == 1) return true;
				if (n.doubleValue() == 0) return false;
				throw new Undetermined("the value " + n + " given for '" + feature.name + "' is neither true (1) nor false (0)");
			}
			Dimension declaredDimension = units.ofQuantityFeature(feature);
			return Quantity.finite(n.doubleValue(), declaredDimension == null ? Dimension.ONE : declaredDimension);
		}
		if (raw instanceof List<?> list) return list.stream().map(item -> external(item, feature)).toList();
		if (raw instanceof Map<?, ?> map && map.get("value") instanceof Number n
				&& map.get("unit") instanceof String unitName) {
			Element named = unitNamed(unitName);
			if (units.isScale(named)) return units.scale(named).at(n.doubleValue());
			Quantity unit = units.of(named);
			return Quantity.finite(n.doubleValue() * unit.value(), unit.dimension()).as(kindOf(named));
		}
		throw new Undetermined("the override of '" + feature.name + "' is not a value");
	}

	private Element unitNamed(String name) {
		for (String candidate : new String[] { "SI::" + name, "USCustomaryUnits::" + name, name }) {
			Element unit = resolver.find(candidate);
			if (unit != null && (units.isUnit(unit) || units.isScale(unit))) return unit;
		}
		throw new Undetermined("unknown unit '" + name + "'");
	}

	/* ---- operators ---- */

	private Object binary(Expr x, Instance context, Map<Element, Object> locals) {
		Expr left = x.args.get(0);
		Expr right = x.args.get(1);
		return switch (x.op) {
			case "and", "&" -> decided(false, left, right, context, locals);
			case "or", "|" -> decided(true, left, right, context, locals);
			case "implies" -> implies(left, right, context, locals);
			case "??" -> {
				Object first = evaluate(left, context, locals);
				yield first instanceof List<?> list && list.isEmpty() ? evaluate(right, context, locals) : first;
			}
			default -> {
				Object a = evaluate(left, context, locals);
				Object b = evaluate(right, context, locals);
				if (NUMERIC.contains(x.op)) {
					requireOne(left, a);
					requireOne(right, b);
				}
				yield operators.binary(x.op, a, b);
			}
		};
	}

	private static final Set<String> NUMERIC = Set.of("+", "-", "*", "/", "%", "**", "^", "<", ">", "<=", ">=");

	/** A named feature with several values cannot be computed with as if it were one. */
	private static void requireOne(Expr operand, Object value) {
		if (value instanceof List<?> list && list.size() > 1 && operand.ref != null) {
			throw new Undetermined("'" + operand.ref.text + "' has " + list.size()
					+ " values; combine them with sum() or count them with size()");
		}
	}

	/** 'and' and 'or': one deciding operand settles the result even if the other is unknown. */
	private boolean decided(boolean deciding, Expr left, Expr right, Instance context, Map<Element, Object> locals) {
		Undetermined unknown = null;
		for (Expr operand : new Expr[] { left, right }) {
			try {
				if (truth(evaluate(operand, context, locals)) == deciding) return deciding;
			} catch (Undetermined e) {
				unknown = e;
			}
		}
		if (unknown != null) throw unknown;
		return !deciding;
	}

	private boolean implies(Expr left, Expr right, Instance context, Map<Element, Object> locals) {
		Undetermined unknown = null;
		try {
			if (!truth(evaluate(left, context, locals))) return true;
		} catch (Undetermined e) {
			unknown = e;
		}
		if (truth(evaluate(right, context, locals))) return true;
		if (unknown != null) throw unknown;
		return false;
	}

	private Object sequence(Expr x, Instance context, Map<Element, Object> locals) {
		List<Object> result = new ArrayList<>();
		for (Expr arg : x.args) add(result, evaluate(arg, context, locals));
		return result;
	}

	private Object quantity(Expr x, Instance context, Map<Element, Object> locals) {
		Object value = evaluate(x.args.get(0), context, locals);
		Object unit = evaluate(x.args.get(1), context, locals);
		if (value instanceof Quantity v && unit instanceof Quantity u && v.dimension().isOne()) {
			Element unitFeature = x.args.get(1).ref == null ? null : x.args.get(1).ref.target;
			return Quantity.finite(v.value() * u.value(), u.dimension()).as(kindOf(unitFeature));
		}
		if (value instanceof Quantity v && unit instanceof Units.Scale s && v.dimension().isOne()) {
			return s.at(v.value());
		}
		throw new Undetermined("'[ ]' needs a number and a unit of measure");
	}

	private Quantity.Temperature kindOf(Element unit) {
		return unit != null && temperatures.isDifferenceUnit(unit) ? Quantity.Temperature.DIFFERENCE
				: Quantity.Temperature.UNKNOWN;
	}

	private Object index(Expr x, Instance context, Map<Element, Object> locals) {
		Object base = evaluate(x.args.get(0), context, locals);
		Object at = evaluate(x.args.get(1), context, locals);
		List<?> list = base instanceof List<?> l ? l : List.of(base);
		if (at instanceof Quantity q && q.value() == Math.rint(q.value()) && q.value() >= 1 && q.value() <= list.size()) {
			return list.get((int) q.value() - 1);
		}
		throw new Undetermined("the index is outside the sequence");
	}

	private Object classify(Expr x, Instance context, Map<Element, Object> locals) {
		if (x.args.isEmpty() || x.ref.target == null) throw new Undetermined("this classification cannot be evaluated");
		Object value = raw(x.args.get(0), context, locals);
		if (x.op.equals("as")) return value;
		if (value instanceof Instance i) noteTested(i);
		if (value instanceof Instance instance && !x.op.equals("meta")) {
			return resolver.conforms(instance.element, x.ref.target);
		}
		throw new Undetermined("this classification cannot be evaluated");
	}

	Map<Element, Object> bind(Map<Element, Object> locals, Element parameter, Object value) {
		Map<Element, Object> result = new HashMap<>(locals);
		result.put(parameter, value);
		return result;
	}
}
