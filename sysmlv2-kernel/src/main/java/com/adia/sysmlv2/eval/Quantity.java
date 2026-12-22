package com.adia.sysmlv2.eval;

/** A number in coherent base units with its dimension. */
public record Quantity(double value, Dimension dimension) {
	static Quantity of(double value) {
		return finite(value, Dimension.ONE);
	}

	static Quantity finite(double value, Dimension dimension) {
		if (!Double.isFinite(value)) throw new Undetermined("the result is not a finite number");
		return new Quantity(value, dimension);
	}
}
