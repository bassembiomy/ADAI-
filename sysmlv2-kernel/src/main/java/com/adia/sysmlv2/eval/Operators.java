package com.adia.sysmlv2.eval;

import java.util.ArrayList;
import java.util.List;

/** Unary and binary operators on values, with dimension checking. */
final class Operators {
	private static final double TOLERANCE = 1e-12;

	Object unary(String op, Object value) {
		if (op.equals("not") || op.equals("~")) return !Evaluator.truth(value);
		Quantity q = number(value);
		return op.equals("-") ? Quantity.finite(-q.value(), q.dimension()) : q;
	}

	Object binary(String op, Object left, Object right) {
		return switch (op) {
			case "==", "===" -> equal(left, right);
			case "!=", "!==" -> !equal(left, right);
			case "xor" -> Evaluator.truth(left) ^ Evaluator.truth(right);
			case "<", ">", "<=", ">=" -> compare(op, left, right);
			case ".." -> range(number(left), number(right));
			case "+" -> left instanceof String a && right instanceof String b ? a + b : sum(number(left), number(right), 1);
			case "-" -> sum(number(left), number(right), -1);
			case "*" -> multiply(number(left), number(right), 1);
			case "/" -> multiply(number(left), number(right), -1);
			case "%" -> remainder(number(left), number(right));
			case "**", "^" -> power(number(left), number(right));
			default -> throw new Undetermined("operator '" + op + "' is not supported");
		};
	}

	static Quantity number(Object value) {
		if (value instanceof Quantity q) return q;
		if (value instanceof List<?> list && list.size() == 1) return number(list.get(0));
		if (value instanceof Instance i) throw new Undetermined("'" + i.element.name + "' has no value");
		throw new Undetermined("a numeric operand is missing");
	}

	private static void sameDimension(Quantity a, Quantity b) {
		if (!a.dimension().equals(b.dimension())) {
			throw new Undetermined("dimensions differ: [" + a.dimension() + "] and [" + b.dimension() + "]");
		}
	}

	private static void comparable(Quantity a, Quantity b) {
		if (!a.dimension().equals(b.dimension()) && (a.dimension().isOne() || b.dimension().isOne())) {
			throw new Undetermined("a number without a unit cannot be compared with a value that has a unit");
		}
		sameDimension(a, b);
		if (Temperatures.incomparable(a.temperature(), b.temperature())) {
			throw new Undetermined("a temperature cannot be compared with a temperature difference; "
					+ "state temperatures in '°C_abs', '°F_abs' or K");
		}
	}

	private static boolean close(double a, double b) {
		return a == b || Math.abs(a - b) <= TOLERANCE * Math.max(Math.abs(a), Math.abs(b));
	}

	private static boolean equal(Object left, Object right) {
		if (left instanceof List<?> a && a.size() == 1) return equal(a.get(0), right);
		if (right instanceof List<?> b && b.size() == 1) return equal(left, b.get(0));
		if (left instanceof List<?> a && right instanceof List<?> b) {
			if (a.size() != b.size()) return false;
			for (int i = 0; i < a.size(); i++) {
				if (!equal(a.get(i), b.get(i))) return false;
			}
			return true;
		}
		if (left instanceof Quantity a && right instanceof Quantity b) {
			comparable(a, b);
			return close(a.value(), b.value());
		}
		if (left instanceof Quantity || right instanceof Quantity) {
			throw new Undetermined("a number is compared with something that is not a number");
		}
		if (left instanceof Instance a && right instanceof Instance b && a != b && a.element == b.element) {
			throw new Undetermined("it is not known whether the two occurrences of '" + a.element.name + "' are the same");
		}
		return left.equals(right);
	}

	private static boolean compare(String op, Object left, Object right) {
		int order;
		if (left instanceof String a && right instanceof String b) {
			order = a.compareTo(b);
		} else {
			Quantity a = number(left);
			Quantity b = number(right);
			comparable(a, b);
			order = close(a.value(), b.value()) ? 0 : Double.compare(a.value(), b.value());
		}
		return switch (op) {
			case "<" -> order < 0;
			case ">" -> order > 0;
			case "<=" -> order <= 0;
			default -> order >= 0;
		};
	}

	private static Object range(Quantity from, Quantity to) {
		if (from.value() != Math.rint(from.value()) || to.value() != Math.rint(to.value())
				|| to.value() - from.value() > 100_000) {
			throw new Undetermined("the range is not a reasonable integer range");
		}
		List<Object> result = new ArrayList<>();
		for (double v = from.value(); v <= to.value(); v++) result.add(Quantity.of(v));
		return result;
	}

	private static Quantity sum(Quantity a, Quantity b, int sign) {
		sameDimension(a, b);
		return Quantity.finite(a.value() + sign * b.value(), a.dimension())
				.as(Temperatures.combined(sign, a.temperature(), b.temperature()));
	}

	private static Quantity multiply(Quantity a, Quantity b, int sign) {
		double value = sign > 0 ? a.value() * b.value() : a.value() / b.value();
		Quantity result = Quantity.finite(value, a.dimension().times(b.dimension(), sign));
		// Scaling by a plain number keeps a temperature what it is.
		if (b.dimension().isOne()) return result.as(a.temperature());
		return a.dimension().isOne() && sign > 0 ? result.as(b.temperature()) : result;
	}

	private static Quantity remainder(Quantity a, Quantity b) {
		sameDimension(a, b);
		return Quantity.finite(a.value() % b.value(), a.dimension());
	}

	private static Quantity power(Quantity base, Quantity exponent) {
		if (!exponent.dimension().isOne()) throw new Undetermined("an exponent must be a plain number");
		return Quantity.finite(Math.pow(base.value(), exponent.value()),
				Dimension.ONE.times(base.dimension(), exponent.value()));
	}
}
