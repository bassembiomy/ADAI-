package com.adia.sysmlv2.eval;

import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Collectors;

/** Exponents of the base quantities. */
public record Dimension(Map<String, Double> exponents) {
	public static final Dimension ONE = new Dimension(new TreeMap<>());

	static Dimension of(String base, double exponent) {
		return ONE.times(new Dimension(new TreeMap<>(Map.of(base, exponent))), 1);
	}

	/** this * other^power */
	Dimension times(Dimension other, double power) {
		Map<String, Double> result = new TreeMap<>(exponents);
		other.exponents.forEach((base, exponent) -> result.merge(base, exponent * power, Double::sum));
		result.values().removeIf(x -> Math.abs(x) < 1e-12);
		return new Dimension(result);
	}

	boolean isOne() {
		return exponents.isEmpty();
	}

	/** SI base units of the ISQ base quantities; other quantities keep their own name. */
	private static final Map<String, String> BASE_UNITS = Map.of("L", "m", "M", "kg", "T", "s", "I", "A", "Θ", "K",
			"N", "mol", "J", "cd");

	/** The coherent unit of the dimension, such as kg⋅m⋅s^-2. */
	String inBaseUnits() {
		return exponents.entrySet().stream()
				.map(e -> BASE_UNITS.getOrDefault(e.getKey(), e.getKey()) + power(e.getValue()))
				.collect(Collectors.joining("⋅"));
	}

	@Override
	public String toString() {
		return exponents.entrySet().stream().map(e -> e.getKey() + power(e.getValue()))
				.collect(Collectors.joining("⋅"));
	}

	private static String power(double exponent) {
		if (exponent == 1) return "";
		return exponent == Math.rint(exponent) ? "^" + (long) exponent : "^" + exponent;
	}
}
