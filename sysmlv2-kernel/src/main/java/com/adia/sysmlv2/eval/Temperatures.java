package com.adia.sysmlv2.eval;

import com.adia.sysmlv2.eval.Quantity.Temperature;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.resolve.Resolver;

/** Tells temperatures from temperature differences by the types of the quantity libraries. */
public final class Temperatures {
	private final Resolver resolver;

	public Temperatures(Resolver resolver) {
		this.resolver = resolver;
	}

	private boolean conforms(Element element, String type) {
		Element wanted = resolver.find(type);
		return wanted != null && resolver.conforms(element, wanted);
	}

	/** A unit such as the degree Celsius that is defined for intervals only, unlike the kelvin. */
	public boolean isDifferenceUnit(Element unit) {
		return !unit.isDefinition() && conforms(unit, "ISQ::TemperatureDifferenceUnit")
				&& !conforms(unit, "ISQBase::ThermodynamicTemperatureUnit");
	}

	public boolean isAbsoluteFeature(Element feature) {
		return feature.isFeature() && conforms(feature, "ISQBase::ThermodynamicTemperatureValue");
	}

	/** What an expression is, as far as that can be seen without evaluating it. */
	public Temperature kind(Expr x) {
		return kind(x, 0);
	}

	private Temperature kind(Expr x, int level) {
		if (x == null || level > 20) return Temperature.UNKNOWN;
		switch (x.kind) {
			case QUANTITY -> {
				Element unit = x.args.get(1).ref == null ? null : x.args.get(1).ref.target;
				if (unit == null) return Temperature.UNKNOWN;
				if (isDifferenceUnit(unit)) return Temperature.DIFFERENCE;
				return conforms(unit, "MeasurementReferences::IntervalScale") ? Temperature.ABSOLUTE : Temperature.UNKNOWN;
			}
			case NAME, CHAIN -> {
				Element target = x.ref.target;
				if (target == null) return Temperature.UNKNOWN;
				if (isAbsoluteFeature(target)) return Temperature.ABSOLUTE;
				return target.value == null ? Temperature.UNKNOWN : kind(target.value.expr, level + 1);
			}
			case UNARY -> {
				return kind(x.args.get(0), level + 1);
			}
			case BINARY -> {
				if (!x.op.equals("+") && !x.op.equals("-")) return Temperature.UNKNOWN;
				return combined(x.op.equals("+") ? 1 : -1, kind(x.args.get(0), level + 1), kind(x.args.get(1), level + 1));
			}
			default -> {
				return Temperature.UNKNOWN;
			}
		}
	}

	static Temperature combined(int sign, Temperature a, Temperature b) {
		if (sign < 0 && a == Temperature.ABSOLUTE) {
			if (b == Temperature.ABSOLUTE) return Temperature.DIFFERENCE;
			return b == Temperature.DIFFERENCE ? Temperature.ABSOLUTE : Temperature.UNKNOWN;
		}
		if (a == Temperature.ABSOLUTE || b == Temperature.ABSOLUTE) return Temperature.ABSOLUTE;
		return a == Temperature.DIFFERENCE || b == Temperature.DIFFERENCE ? Temperature.DIFFERENCE : Temperature.UNKNOWN;
	}

	public static boolean incomparable(Temperature a, Temperature b) {
		return a == Temperature.ABSOLUTE && b == Temperature.DIFFERENCE
				|| a == Temperature.DIFFERENCE && b == Temperature.ABSOLUTE;
	}
}
