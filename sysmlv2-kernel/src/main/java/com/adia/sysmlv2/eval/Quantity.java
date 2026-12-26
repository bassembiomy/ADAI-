package com.adia.sysmlv2.eval;

/** A number in coherent base units with its dimension, and what kind of temperature it is, if one. */
public record Quantity(double value, Dimension dimension, Temperature temperature) {
	/** A point on the temperature scale and an interval of temperature cannot be compared. */
	public enum Temperature {
		UNKNOWN, ABSOLUTE, DIFFERENCE
	}

	Quantity(double value, Dimension dimension) {
		this(value, dimension, Temperature.UNKNOWN);
	}

	static Quantity of(double value) {
		return finite(value, Dimension.ONE);
	}

	static Quantity finite(double value, Dimension dimension) {
		if (!Double.isFinite(value)) throw new Undetermined("the result is not a finite number");
		return new Quantity(value, dimension);
	}

	Quantity as(Temperature kind) {
		return kind == temperature ? this : new Quantity(value, dimension, kind);
	}
}
