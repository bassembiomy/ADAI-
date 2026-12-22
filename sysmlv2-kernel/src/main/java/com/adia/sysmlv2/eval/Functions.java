package com.adia.sysmlv2.eval;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.BinaryOperator;
import java.util.function.DoubleUnaryOperator;
import java.util.function.Function;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;

/** Invocations: calculations written in the model and the library's collection and math functions. */
final class Functions {
	private final Evaluator evaluator;
	private final Operators operators = new Operators();

	Functions(Evaluator evaluator) {
		this.evaluator = evaluator;
	}

	Object invoke(Expr x, Instance context, Map<Element, Object> locals) {
		Element target = x.ref.target;
		if (target == null) throw new Undetermined("'" + x.ref.text + "' is not resolved");
		if (target.isLibrary) return library(target.name, x.args, context, locals);
		if (".".equals(x.op)) throw new Undetermined("invocation through a feature chain is not supported");
		List<Object> values = new ArrayList<>();
		for (Expr argument : x.args) values.add(evaluator.evaluate(argument, context, locals));
		return call(target, values, x);
	}

	private Object call(Element function, List<Object> values, Expr x) {
		List<Element> parameters = parameters(function, 0);
		Instance call = new Instance(function, evaluator.instance(function).parent, "");
		for (int i = 0; i < values.size(); i++) {
			Element parameter;
			if (x.argRefs != null && x.argRefs.get(i) != null) {
				parameter = x.argRefs.get(i).target;
			} else {
				parameter = i < parameters.size() ? parameters.get(i) : null;
			}
			if (parameter == null) throw new Undetermined("too many arguments for '" + function.name + "'");
			call.bound.put(parameter, values.get(i));
		}
		Element body = withResult(function, 0);
		if (body == null) throw new Undetermined("'" + function.name + "' has no result");
		if (body.expression != null) return evaluator.evaluate(body.expression, call);
		for (Element child : body.children) {
			if ("return".equals(child.role)) return evaluator.feature(child, call);
		}
		throw new Undetermined("'" + function.name + "' has no result");
	}

	private List<Element> parameters(Element function, int level) {
		List<Element> result = new ArrayList<>();
		for (Element child : function.children) {
			if (child.direction != null && !"return".equals(child.role)) result.add(child);
		}
		if (result.isEmpty() && level < 10) {
			for (Element general : evaluator.resolver.generals(function)) {
				if (!general.isLibrary) return parameters(general, level + 1);
			}
		}
		return result;
	}

	private Element withResult(Element function, int level) {
		if (function.expression != null) return function;
		for (Element child : function.children) {
			if ("return".equals(child.role) && child.value != null) return function;
		}
		if (level < 10) {
			for (Element general : evaluator.resolver.generals(function)) {
				Element found = general.isLibrary ? null : withResult(general, level + 1);
				if (found != null) return found;
			}
		}
		return null;
	}

	/* ---- bodies ---- */

	/** A one- or two-parameter function written as an expression body. */
	private Function<Object[], Object> lambda(Expr x, Instance context, Map<Element, Object> locals) {
		if (x.kind != Expr.Kind.BODY || x.body.expression == null) {
			throw new Undetermined("the function argument is not an expression body");
		}
		List<Element> parameters = x.body.children.stream().filter(Element::isFeature).toList();
		return values -> {
			Map<Element, Object> bound = locals;
			for (int i = 0; i < Math.min(values.length, parameters.size()); i++) {
				bound = evaluator.bind(bound, parameters.get(i), values[i]);
			}
			return evaluator.evaluate(x.body.expression, context, bound);
		};
	}

	private static List<?> list(Object value) {
		return value instanceof List<?> l ? l : List.of(value);
	}

	Object select(Object source, Expr body, Instance context, Map<Element, Object> locals) {
		Function<Object[], Object> test = lambda(body, context, locals);
		return list(source).stream().filter(item -> Evaluator.truth(test.apply(new Object[] { item }))).toList();
	}

	Object collect(Object source, Expr body, Instance context, Map<Element, Object> locals) {
		Function<Object[], Object> map = lambda(body, context, locals);
		List<Object> result = new ArrayList<>();
		for (Object item : list(source)) Evaluator.add(result, map.apply(new Object[] { item }));
		return result;
	}

	/** True or false only if every element that matters can be decided. */
	private static boolean quantified(boolean universal, Object source, Function<Object[], Object> test) {
		Undetermined unknown = null;
		for (Object item : list(source)) {
			try {
				if (Evaluator.truth(test.apply(new Object[] { item })) != universal) return !universal;
			} catch (Undetermined e) {
				unknown = e;
			}
		}
		if (unknown != null) throw unknown;
		return universal;
	}

	/* ---- library functions ---- */

	private Object library(String name, List<Expr> args, Instance context, Map<Element, Object> locals) {
		if (args.isEmpty()) throw new Undetermined("'" + name + "' needs an argument");
		Object first = evaluator.evaluate(args.get(0), context, locals);
		if (args.size() == 2 && args.get(1).kind == Expr.Kind.BODY) {
			return higherOrder(name, first, args.get(1), context, locals);
		}
		List<Object> rest = new ArrayList<>();
		for (int i = 1; i < args.size(); i++) rest.add(evaluator.evaluate(args.get(i), context, locals));
		return apply(name, first, rest);
	}

	private Object higherOrder(String name, Object first, Expr body, Instance context, Map<Element, Object> locals) {
		switch (name) {
			case "forAll":
				return quantified(true, first, lambda(body, context, locals));
			case "exists":
				return quantified(false, first, lambda(body, context, locals));
			case "collect":
				return collect(first, body, context, locals);
			case "select":
				return select(first, body, context, locals);
			case "selectOne": {
				List<?> found = list(select(first, body, context, locals));
				return found.isEmpty() ? List.of() : found.get(0);
			}
			case "reject": {
				Function<Object[], Object> test = lambda(body, context, locals);
				return list(first).stream().filter(i -> !Evaluator.truth(test.apply(new Object[] { i }))).toList();
			}
			case "reduce": {
				Function<Object[], Object> join = lambda(body, context, locals);
				return reduce(list(first), (a, b) -> join.apply(new Object[] { a, b }));
			}
			default:
				throw new Undetermined("function '" + name + "' is not supported");
		}
	}

	private static Object reduce(List<?> items, BinaryOperator<Object> join) {
		if (items.isEmpty()) return List.of();
		Object result = items.get(0);
		for (int i = 1; i < items.size(); i++) result = join.apply(result, items.get(i));
		return result;
	}

	private Object apply(String name, Object first, List<Object> rest) {
		List<?> items = list(first);
		return switch (name) {
			case "sum", "sum0" -> items.isEmpty() ? Quantity.of(0)
					: reduce(items, (a, b) -> operators.binary("+", a, b));
			case "product", "product1" -> items.isEmpty() ? Quantity.of(1)
					: reduce(items, (a, b) -> operators.binary("*", a, b));
			case "min", "max" -> extreme(name.equals("min"), first, rest);
			case "size" -> Quantity.of(items.size());
			case "isEmpty" -> items.isEmpty();
			case "notEmpty" -> !items.isEmpty();
			case "includes" -> contains(items, list(second(name, rest)));
			case "excludes" -> list(second(name, rest)).stream().noneMatch(v -> contains(items, List.of(v)));
			case "including", "union" -> concat(items, second(name, rest));
			case "excluding" -> filtered(items, list(second(name, rest)), false);
			case "intersection" -> filtered(items, list(second(name, rest)), true);
			case "head" -> items.isEmpty() ? List.of() : items.get(0);
			case "tail" -> items.isEmpty() ? List.of() : items.subList(1, items.size());
			case "last" -> items.isEmpty() ? List.of() : items.get(items.size() - 1);
			case "allTrue" -> items.stream().allMatch(Evaluator::truth);
			case "anyTrue" -> items.stream().anyMatch(Evaluator::truth);
			case "abs" -> plain(Math::abs, first);
			case "floor" -> plain(Math::floor, first);
			case "round" -> plain(v -> Math.floor(v + 0.5), first);
			case "sqrt" -> operators.binary("**", first, Quantity.of(0.5));
			case "sin" -> dimensionless(Math::sin, first);
			case "cos" -> dimensionless(Math::cos, first);
			case "tan" -> dimensionless(Math::tan, first);
			case "arcsin" -> dimensionless(Math::asin, first);
			case "arccos" -> dimensionless(Math::acos, first);
			case "arctan" -> dimensionless(Math::atan, first);
			default -> throw new Undetermined("function '" + name + "' is not supported");
		};
	}

	private static Object second(String name, List<Object> rest) {
		if (rest.isEmpty()) throw new Undetermined("'" + name + "' needs two arguments");
		return rest.get(0);
	}

	private Object extreme(boolean smallest, Object first, List<Object> rest) {
		List<Object> all = new ArrayList<>();
		Evaluator.add(all, first);
		rest.forEach(v -> Evaluator.add(all, v));
		if (all.isEmpty()) throw new Undetermined("there is nothing to take an extreme of");
		return reduce(all, (a, b) -> Evaluator.truth(operators.binary(smallest ? "<=" : ">=", a, b)) ? a : b);
	}

	private boolean contains(List<?> items, List<?> wanted) {
		return wanted.stream()
				.allMatch(w -> items.stream().anyMatch(i -> Evaluator.truth(operators.binary("==", i, w))));
	}

	private Object filtered(List<?> items, List<?> others, boolean keep) {
		return items.stream().filter(v -> contains(others, List.of(v)) == keep).toList();
	}

	private static Object concat(List<?> items, Object more) {
		List<Object> result = new ArrayList<>(items);
		Evaluator.add(result, more);
		return result;
	}

	private static Quantity plain(DoubleUnaryOperator f, Object value) {
		Quantity q = Operators.number(value);
		return Quantity.finite(f.applyAsDouble(q.value()), q.dimension());
	}

	private static Quantity dimensionless(DoubleUnaryOperator f, Object value) {
		Quantity q = Operators.number(value);
		if (!q.dimension().isOne()) throw new Undetermined("a plain number is required");
		return Quantity.of(f.applyAsDouble(q.value()));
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
