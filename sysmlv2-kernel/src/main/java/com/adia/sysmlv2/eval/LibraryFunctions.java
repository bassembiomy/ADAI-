package com.adia.sysmlv2.eval;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import java.util.function.BinaryOperator;
import java.util.function.DoubleUnaryOperator;

/**
 * The functions of the Kernel Function Library on values. A function that is not listed here is
 * reported as not supported; nothing is approximated.
 */
final class LibraryFunctions {
	private final Operators operators = new Operators();

	Object apply(String name, List<Object> args) {
		Object first = argument(name, args, 0);
		List<?> items = list(first);
		return switch (name) {
			case "+", "-" -> args.size() == 1 ? operators.unary(name, first) : binary(name, args);
			case "not", "~" -> operators.unary(name, first);
			case "*", "/", "**", "^", "%", "<", ">", "<=", ">=", "==", "===", "!=", "!==", "xor", ".." ->
				binary(name, args);
			case "&" -> Evaluator.truth(first) & Evaluator.truth(argument(name, args, 1));
			case "|" -> Evaluator.truth(first) | Evaluator.truth(argument(name, args, 1));
			case "sum", "product", "product1", "sum0" -> aggregate(name, items, args);
			case "max", "min" -> extreme(name, args);
			case "size" -> Quantity.of(items.size());
			case "isEmpty" -> items.isEmpty();
			case "notEmpty" -> !items.isEmpty();
			case "includes", "containsAll", "contains" -> contains(items, second(name, args));
			case "excludes" -> second(name, args).stream().noneMatch(v -> contains(items, List.of(v)));
			case "includesOnly" -> contains(items, second(name, args)) && contains(second(name, args), items);
			case "equals", "same" -> equalSequences(items, second(name, args));
			case "including", "union" -> concat(items, second(name, args));
			case "excluding" -> filtered(items, second(name, args), false);
			case "intersection" -> filtered(items, second(name, args), true);
			case "includingAt" -> includingAt(items, second(name, args), args);
			case "excludingAt" -> excludingAt(items, args);
			case "subsequence" -> subsequence(items, args);
			case "#" -> items.get(position(name, args, 1, items.size()) - 1);
			case "head" -> items.isEmpty() ? List.of() : items.get(0);
			case "tail" -> items.isEmpty() ? List.of() : items.subList(1, items.size());
			case "last" -> items.isEmpty() ? List.of() : items.get(items.size() - 1);
			case "allTrue" -> items.stream().allMatch(Evaluator::truth);
			case "anyTrue" -> items.stream().anyMatch(Evaluator::truth);
			case "abs" -> plain(Math::abs, first);
			case "floor" -> plain(Math::floor, first);
			case "round" -> plain(v -> Math.floor(v + 0.5), first);
			case "sqrt" -> operators.binary("**", first, Quantity.of(0.5));
			case "isZero" -> Operators.number(first).value() == 0;
			case "isUnit" -> Operators.number(first).value() == 1;
			case "re" -> Operators.number(first);
			case "im" -> Quantity.finite(0, Operators.number(first).dimension());
			case "arg" -> Quantity.of(Operators.number(first).value() < 0 ? Math.PI : 0);
			case "gcd" -> gcd(first, argument(name, args, 1));
			case "rat" -> operators.binary("/", first, argument(name, args, 1));
			case "sin" -> dimensionless(Math::sin, first);
			case "cos" -> dimensionless(Math::cos, first);
			case "tan" -> dimensionless(Math::tan, first);
			case "cot" -> dimensionless(v -> 1 / Math.tan(v), first);
			case "arcsin" -> dimensionless(Math::asin, first);
			case "arccos" -> dimensionless(Math::acos, first);
			case "arctan" -> dimensionless(Math::atan, first);
			case "deg" -> dimensionless(v -> v * 180 / Math.PI, first);
			case "rad" -> dimensionless(v -> v * Math.PI / 180, first);
			case "ToString" -> text(first);
			case "ToBoolean" -> toBoolean(first);
			case "ToReal", "ToRational" -> toNumber(first);
			case "ToInteger" -> toInteger(first);
			case "ToNatural" -> toNatural(first);
			case "Length" -> Quantity.of(string(name, first).codePointCount(0, string(name, first).length()));
			case "Substring" -> substring(string(name, first), args);
			case "VectorOf", "CartesianVectorOf" -> numbers(items);
			case "CartesianThreeVectorOf" -> threeVector(items);
			case "isZeroVector", "isCartesianZeroVector" ->
				numbers(items).stream().allMatch(v -> Operators.number(v).value() == 0);
			case "inner", "cartesianInner" -> inner(items, second(name, args));
			case "norm", "cartesianNorm" -> norm(items);
			case "angle", "cartesianAngle" -> angle(items, second(name, args));
			case "cartesian+" -> pairwise("+", items, second(name, args));
			case "cartesian-" -> pairwise("-", items, second(name, args));
			case "scalarVectorMult", "cartesianScalarVectorMult" -> scale("*", second(name, args), first);
			case "vectorScalarMult", "cartesianVectorScalarMult" -> scale("*", items, argument(name, args, 1));
			case "vectorScalarDiv" -> scale("/", items, argument(name, args, 1));
			default -> throw new Undetermined("function " + name + " is not supported");
		};
	}

	private static Object argument(String name, List<Object> args, int index) {
		if (index >= args.size()) throw new Undetermined("'" + name + "' needs more arguments");
		return args.get(index);
	}

	private static List<?> second(String name, List<Object> args) {
		return list(argument(name, args, 1));
	}

	private static List<?> list(Object value) {
		return value instanceof List<?> l ? l : List.of(value);
	}

	private Object binary(String op, List<Object> args) {
		return operators.binary(op, argument(op, args, 0), argument(op, args, 1));
	}

	static Object reduce(List<?> items, BinaryOperator<Object> join) {
		if (items.isEmpty()) return List.of();
		Object result = items.get(0);
		for (int i = 1; i < items.size(); i++) result = join.apply(result, items.get(i));
		return result;
	}

	private Object aggregate(String name, List<?> items, List<Object> args) {
		boolean sum = name.startsWith("sum");
		if (items.isEmpty()) return args.size() > 1 ? args.get(1) : Quantity.of(sum ? 0 : 1);
		return reduce(items, (a, b) -> operators.binary(sum ? "+" : "*", a, b));
	}

	private Object extreme(String name, List<Object> args) {
		List<Object> all = new ArrayList<>();
		args.forEach(v -> Evaluator.add(all, v));
		if (all.isEmpty()) throw new Undetermined("there is nothing to take an extreme of");
		String keep = name.equals("min") ? "<=" : ">=";
		return reduce(all, (a, b) -> Evaluator.truth(operators.binary(keep, a, b)) ? a : b);
	}

	private boolean contains(List<?> items, List<?> wanted) {
		return wanted.stream()
				.allMatch(w -> items.stream().anyMatch(i -> Evaluator.truth(operators.binary("==", i, w))));
	}

	private boolean equalSequences(List<?> a, List<?> b) {
		if (a.size() != b.size()) return false;
		for (int i = 0; i < a.size(); i++) {
			if (!Evaluator.truth(operators.binary("==", a.get(i), b.get(i)))) return false;
		}
		return true;
	}

	private Object filtered(List<?> items, List<?> others, boolean keep) {
		return items.stream().filter(v -> contains(others, List.of(v)) == keep).toList();
	}

	private static List<Object> concat(List<?> items, List<?> more) {
		List<Object> result = new ArrayList<>(items);
		Evaluator.add(result, more);
		return result;
	}

	/** A 1-based position within 1..max. */
	private static int position(String name, List<Object> args, int index, int max) {
		double value = Operators.number(argument(name, args, index)).value();
		if (value != Math.rint(value) || value < 1 || value > max) {
			throw new Undetermined("'" + name + "' has a position outside the sequence");
		}
		return (int) value;
	}

	/** As the library defines it, the element at the index is replaced by the values. */
	private static Object includingAt(List<?> items, List<?> values, List<Object> args) {
		int at = position("includingAt", args, 2, items.size() + 1);
		List<Object> result = new ArrayList<>(items.subList(0, at - 1));
		result.addAll(values);
		if (at <= items.size()) result.addAll(items.subList(at, items.size()));
		return result;
	}

	private static Object excludingAt(List<?> items, List<Object> args) {
		int from = position("excludingAt", args, 1, items.size());
		int to = args.size() > 2 ? position("excludingAt", args, 2, items.size()) : from;
		List<Object> result = new ArrayList<>(items.subList(0, from - 1));
		result.addAll(items.subList(Math.max(to, from - 1), items.size()));
		return result;
	}

	private static Object subsequence(List<?> items, List<Object> args) {
		double from = Operators.number(argument("subsequence", args, 1)).value();
		double to = args.size() > 2 ? Operators.number(args.get(2)).value() : items.size();
		if (from != Math.rint(from) || to != Math.rint(to) || from < 1 || to > items.size()) {
			throw new Undetermined("'subsequence' has a position outside the sequence");
		}
		return to < from ? List.of() : items.subList((int) from - 1, (int) to);
	}

	private static Quantity plain(DoubleUnaryOperator f, Object value) {
		Quantity q = Operators.number(value);
		return Quantity.finite(f.applyAsDouble(q.value()), q.dimension());
	}

	private static Quantity dimensionless(DoubleUnaryOperator f, Object value) {
		Quantity q = Operators.number(value);
		if (!q.dimension().isOne()) throw new Undetermined("a plain number is required");
		return Quantity.finite(f.applyAsDouble(q.value()), Dimension.ONE);
	}

	private static double integer(Object value) {
		Quantity q = Operators.number(value);
		if (!q.dimension().isOne() || q.value() != Math.rint(q.value())) {
			throw new Undetermined("an integer is required");
		}
		return q.value();
	}

	private static Quantity gcd(Object a, Object b) {
		return Quantity.of(new BigDecimal(integer(a)).toBigInteger()
				.gcd(new BigDecimal(integer(b)).toBigInteger()).doubleValue());
	}

	private static String string(String name, Object value) {
		if (value instanceof String s) return s;
		throw new Undetermined("'" + name + "' needs a string");
	}

	private static String text(Object value) {
		if (value instanceof String s) return s;
		if (value instanceof Boolean b) return b.toString();
		if (value instanceof Quantity q && q.dimension().isOne()) return String.valueOf(Values.json(q));
		throw new Undetermined("'ToString' supports strings, Booleans and plain numbers");
	}

	private static boolean toBoolean(Object value) {
		if (value instanceof Boolean b) return b;
		if ("true".equals(value)) return true;
		if ("false".equals(value)) return false;
		throw new Undetermined("the text is not a Boolean");
	}

	private static Quantity toNumber(Object value) {
		if (value instanceof String s && s.matches("\\s*-?\\d+(\\.\\d+)?([eE][+-]?\\d+)?\\s*")) {
			return Quantity.finite(Double.parseDouble(s), Dimension.ONE);
		}
		if (value instanceof String) throw new Undetermined("the text is not a number");
		return Operators.number(value);
	}

	/** Only exact integers are converted; no rounding rule is assumed. */
	private static Quantity toInteger(Object value) {
		Quantity q = toNumber(value);
		integer(q);
		return q;
	}

	private static Quantity toNatural(Object value) {
		Quantity q = toInteger(value);
		if (q.value() < 0) throw new Undetermined("a natural number cannot be negative");
		return q;
	}

	private static String substring(String s, List<Object> args) {
		int[] points = s.codePoints().toArray();
		int from = position("Substring", args, 1, points.length);
		int to = position("Substring", args, 2, points.length);
		return to < from ? "" : new String(points, from - 1, to - from + 1);
	}

	/* ---- vectors: sequences of numbers ---- */

	private static List<?> numbers(List<?> items) {
		items.forEach(Operators::number);
		return items;
	}

	private static List<?> threeVector(List<?> items) {
		if (items.size() != 3) throw new Undetermined("a three-vector needs three components");
		return numbers(items);
	}

	private List<Object> pairwise(String op, List<?> a, List<?> b) {
		if (a.size() != b.size()) throw new Undetermined("the vectors have different sizes");
		List<Object> result = new ArrayList<>(a.size());
		for (int i = 0; i < a.size(); i++) result.add(operators.binary(op, a.get(i), b.get(i)));
		return result;
	}

	private List<Object> scale(String op, List<?> vector, Object scalar) {
		return vector.stream().map(v -> operators.binary(op, v, scalar)).toList();
	}

	private Object inner(List<?> a, List<?> b) {
		if (a.isEmpty()) throw new Undetermined("the vector is empty");
		return reduce(pairwise("*", a, b), (x, y) -> operators.binary("+", x, y));
	}

	private Object norm(List<?> a) {
		return operators.binary("**", inner(a, a), Quantity.of(0.5));
	}

	private Object angle(List<?> a, List<?> b) {
		Quantity cosine = Operators.number(operators.binary("/", inner(a, b), operators.binary("*", norm(a), norm(b))));
		return Quantity.finite(Math.acos(Math.max(-1, Math.min(1, cosine.value()))), Dimension.ONE);
	}
}
