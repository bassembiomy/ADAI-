package com.adia.sysmlv2.eval;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;

/** Invocations: calculations written in the model, and the dispatch to library functions. */
final class Functions {
	private static final List<String> HIGHER_ORDER = List.of("forAll", "exists", "collect", "select", "selectOne",
			"reject", "reduce", "minimize", "maximize");

	private final Evaluator evaluator;
	private final LibraryFunctions library = new LibraryFunctions();

	Functions(Evaluator evaluator) {
		this.evaluator = evaluator;
	}

	Object invoke(Expr x, Instance context, Map<Element, Object> locals) {
		Element target = x.ref.target;
		if (target == null) throw new Undetermined("'" + x.ref.text + "' is not resolved");
		if (".".equals(x.op)) {
			// receiver.f(arguments): the receiver is the first operand.
			Object receiver = evaluator.raw(x.args.get(0), context, locals);
			return onReceiver(receiver, target, x, 1, context, locals);
		}
		if (x.kind == Expr.Kind.INVOKE && x.ref.segments.stream().anyMatch(s -> s.chained)) {
			return onReceiver(evaluator.receiver(x.ref, context, locals), target, x, 0, context, locals);
		}
		if (target.isLibrary) return libraryCall(target, x, context, locals);
		return call(target, arguments(x, 0, context, locals), x, 0, declaringInstance(target, context));
	}

	private List<Object> values(Expr x, int from, Instance context, Map<Element, Object> locals) {
		List<Object> values = new ArrayList<>();
		for (int i = from; i < x.args.size(); i++) values.add(evaluator.evaluate(x.args.get(i), context, locals));
		return values;
	}

	/** Arguments of a calculation in the model, which may only navigate into them. */
	private List<Object> arguments(Expr x, int from, Instance context, Map<Element, Object> locals) {
		List<Object> values = new ArrayList<>();
		for (int i = from; i < x.args.size(); i++) values.add(evaluator.raw(x.args.get(i), context, locals));
		return values;
	}

	private Object onReceiver(Object receiver, Element feature, Expr x, int from, Instance context,
			Map<Element, Object> locals) {
		if (!(receiver instanceof Instance instance)) {
			throw new Undetermined("'" + feature.name + "' cannot be invoked on a plain value");
		}
		Element function = evaluator.effective(instance.element, feature);
		return call(function, arguments(x, from, context, locals), x, from, instance);
	}

	/** The occurrence among the context's owners that declares the calculation, else its declared one. */
	private Instance declaringInstance(Element function, Instance context) {
		Element owner = function.owner;
		if (owner != null && !owner.isNamespaceOnly()) {
			for (Instance i = context; i != null; i = i.parent) {
				if (i.element == owner || evaluator.resolver.conforms(i.element, owner)) return i;
			}
		}
		if (owner != null && evaluator.isSharedContent(owner)) {
			throw new Undetermined("'" + function.name + "' belongs to a definition; which use is meant is not said");
		}
		return evaluator.instance(function).parent;
	}

	private Object call(Element function, List<Object> values, Expr x, int skipped, Instance owner) {
		List<Element> parameters = parameters(function, 0);
		Instance call = new Instance(function, owner, "");
		for (int i = 0; i < values.size(); i++) {
			Element parameter;
			if (x.argRefs != null && x.argRefs.get(i + skipped) != null) {
				parameter = x.argRefs.get(i + skipped).target;
			} else {
				parameter = i < parameters.size() ? parameters.get(i) : null;
			}
			if (parameter == null) throw new Undetermined("too many arguments for '" + function.name + "'");
			call.bound.put(parameter, values.get(i));
		}
		return result(function, call);
	}

	/** The result of a calculation for the parameter values already bound in the call. */
	private Object result(Element function, Instance call) {
		evaluator.touched.add(function);
		Element body = withResult(function);
		if (body == null) throw new Undetermined("'" + function.name + "' has no result");
		try {
			if (body.expression != null) return evaluator.evaluate(body.expression, call);
			for (Element child : body.children) {
				if ("return".equals(child.role)) return evaluator.feature(child, call);
			}
		} catch (Undetermined e) {
			throw e.named(function.name);
		}
		throw new Undetermined("'" + function.name + "' has no result");
	}

	/** Applies a calculation to values given by position. */
	Object apply(Element function, List<Object> values, Instance owner) {
		List<Element> parameters = parameters(function, 0);
		Instance call = new Instance(function, owner, "");
		for (int i = 0; i < Math.min(values.size(), parameters.size()); i++) {
			call.bound.put(parameters.get(i), values.get(i));
		}
		return result(function, call);
	}

	private List<Element> parameters(Element function, int level) {
		List<Element> result = new ArrayList<>();
		for (Element child : function.children) {
			if (child.direction != null && !"return".equals(child.role)) result.add(child);
		}
		if (result.isEmpty() && level < 10) {
			for (Element general : evaluator.resolver.generals(function)) {
				if (general.isLibrary) continue;
				List<Element> inherited = parameters(general, level + 1);
				if (result.isEmpty()) result = inherited;
				else if (!inherited.isEmpty() && !names(inherited).equals(names(result))) {
					throw new Undetermined("'" + function.name + "' inherits different parameters");
				}
			}
		}
		return result;
	}

	private static List<String> names(List<Element> parameters) {
		return parameters.stream().map(p -> p.name).toList();
	}

	private Element withResult(Element function) {
		List<Element> found = evaluator.resolver.mostSpecific(evaluator.resolver.closure(function).stream()
				.filter(e -> e.expression != null
						|| e.children.stream().anyMatch(c -> "return".equals(c.role) && c.value != null))
				.toList());
		if (found.size() > 1) throw new Undetermined("'" + function.name + "' inherits several results");
		return found.isEmpty() ? null : found.get(0);
	}

	/* ---- library functions ---- */

	private Object libraryCall(Element function, Expr x, Instance context, Map<Element, Object> locals) {
		String name = function.name;
		String from = function.owner == null ? "" : String.valueOf(function.owner.name);
		boolean vectorSum = from.equals("VectorFunctions") && (name.equals("sum") || name.equals("sum0"));
		if (from.equals("ComplexFunctions") || from.equals("OccurrenceFunctions") || vectorSum) {
			throw new Undetermined("function " + from + "::" + name + " is not supported");
		}
		if (name.equals("PassIf")) {
			boolean passing = Evaluator.truth(evaluator.evaluate(x.args.get(0), context, locals));
			Element literal = evaluator.resolver.find("VerificationCases::VerdictKind::" + (passing ? "pass" : "fail"));
			if (literal != null) return literal;
		}
		if (x.args.isEmpty()) throw new Undetermined("'" + name + "' needs an argument");
		Object first = evaluator.evaluate(x.args.get(0), context, locals);
		if (x.args.size() == 2 && HIGHER_ORDER.contains(name)) {
			return higherOrder(name, first, x.args.get(1), context, locals);
		}
		List<Object> arguments = new ArrayList<>();
		arguments.add(first);
		arguments.addAll(values(x, 1, context, locals));
		return library.apply(name, arguments);
	}

	/* ---- functions of functions ---- */

	/** A function argument: an expression body, or a function or calculation passed by name. */
	private Function<List<Object>, Object> function(Expr x, Instance context, Map<Element, Object> locals) {
		if (x.kind == Expr.Kind.NAME && x.ref.target != null) {
			Element target = x.ref.target;
			if (target.isLibrary) return values -> library.apply(target.name, values);
			return values -> apply(target, values, declaringInstance(target, context));
		}
		if (x.kind != Expr.Kind.BODY || x.body.expression == null) {
			throw new Undetermined("the function argument is not an expression body");
		}
		List<Element> parameters = x.body.children.stream().filter(Element::isFeature).toList();
		return values -> {
			Map<Element, Object> bound = locals;
			for (int i = 0; i < Math.min(values.size(), parameters.size()); i++) {
				bound = evaluator.bind(bound, parameters.get(i), values.get(i));
			}
			return evaluator.evaluate(x.body.expression, context, bound);
		};
	}

	private static List<?> list(Object value) {
		return value instanceof List<?> l ? l : List.of(value);
	}

	Object select(Object source, Expr body, Instance context, Map<Element, Object> locals) {
		Function<List<Object>, Object> test = function(body, context, locals);
		return list(source).stream().filter(item -> Evaluator.truth(test.apply(List.of(item)))).toList();
	}

	Object collect(Object source, Expr body, Instance context, Map<Element, Object> locals) {
		Function<List<Object>, Object> map = function(body, context, locals);
		List<Object> result = new ArrayList<>();
		for (Object item : list(source)) Evaluator.add(result, map.apply(List.of(item)));
		return result;
	}

	/** True or false only if every element that matters can be decided. */
	private static boolean quantified(boolean universal, Object source, Function<List<Object>, Object> test) {
		Undetermined unknown = null;
		for (Object item : list(source)) {
			try {
				if (Evaluator.truth(test.apply(List.of(item))) != universal) return !universal;
			} catch (Undetermined e) {
				unknown = e;
			}
		}
		if (unknown != null) throw unknown;
		return universal;
	}

	private Object higherOrder(String name, Object first, Expr body, Instance context, Map<Element, Object> locals) {
		return switch (name) {
			case "forAll" -> quantified(true, first, function(body, context, locals));
			case "exists" -> quantified(false, first, function(body, context, locals));
			case "collect" -> collect(first, body, context, locals);
			case "select" -> select(first, body, context, locals);
			case "selectOne" -> {
				List<?> found = list(select(first, body, context, locals));
				yield found.isEmpty() ? List.of() : found.get(0);
			}
			case "reject" -> {
				Function<List<Object>, Object> test = function(body, context, locals);
				yield list(first).stream().filter(i -> !Evaluator.truth(test.apply(List.of(i)))).toList();
			}
			case "reduce" -> {
				Function<List<Object>, Object> join = function(body, context, locals);
				yield LibraryFunctions.reduce(list(first), (a, b) -> join.apply(List.of(a, b)));
			}
			default -> {
				List<?> scores = list(collect(first, body, context, locals));
				if (scores.isEmpty()) throw new Undetermined("there is nothing to " + name);
				yield library.apply(name.equals("minimize") ? "min" : "max", List.of(scores));
			}
		};
	}

	Object construct(Expr x, Instance context, Map<Element, Object> locals) {
		Element type = x.ref.target;
		if (type == null || type.isLibrary) throw new Undetermined("'" + x.ref.text + "' cannot be constructed");
		Instance result = new Instance(type, evaluator.instance(type).parent, "");
		List<Element> features = type.children.stream().filter(Element::isFeature).toList();
		for (int i = 0; i < x.args.size(); i++) {
			Element feature = x.argRefs != null && x.argRefs.get(i) != null ? x.argRefs.get(i).target
					: i < features.size() ? features.get(i) : null;
			if (feature == null) throw new Undetermined("too many arguments for '" + type.name + "'");
			result.bound.put(feature, evaluator.evaluate(x.args.get(i), context, locals));
		}
		return result;
	}
}
