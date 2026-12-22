package com.adia.sysmlv2.eval;

import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.resolve.Resolver;

/**
 * Units and dimensions read from the standard quantity libraries: prefix and conventional
 * conversions, derived unit expressions and the quantity power factors of unit definitions.
 */
final class Units {
	private final Resolver resolver;
	private final Evaluator evaluator;
	private final Map<Element, Quantity> known = new IdentityHashMap<>();
	private final Map<Element, Boolean> pending = new IdentityHashMap<>();
	/** Simple units that fix a base quantity, with their size in coherent units. */
	private Map<Element, Quantity> anchors;
	private Element unitType;
	private Element quantityType;
	private Element scaleType;

	Units(Resolver resolver, Evaluator evaluator) {
		this.resolver = resolver;
		this.evaluator = evaluator;
	}

	boolean isUnit(Element e) {
		if (unitType == null) unitType = resolver.find("MeasurementReferences::MeasurementUnit");
		return !e.isDefinition() && e.isFeature() && unitType != null && resolver.conforms(e, unitType);
	}

	/** An interval scale: the value of its zero point and of one step, in coherent units. */
	record Scale(Quantity step, double zero) {
		Quantity at(double reading) {
			return Quantity.finite(zero + reading * step.value(), step.dimension()).as(Quantity.Temperature.ABSOLUTE);
		}
	}

	boolean isScale(Element e) {
		if (scaleType == null) scaleType = resolver.find("MeasurementReferences::IntervalScale");
		return !e.isDefinition() && e.isFeature() && scaleType != null && resolver.conforms(e, scaleType);
	}

	/**
	 * Reads the step from the scale's 'unit' and the zero shift from the origin of its coordinate
	 * transformation. The origin is taken as a number in the coherent unit, because the published
	 * '229835/900 [K]' puts the bracket on the divisor.
	 */
	Scale scale(Element scale) {
		Element unit = member(scale, "unit");
		Element origin = null;
		for (Element child : scale.children) {
			Element found = member(child, "origin");
			if (found != null) origin = found;
		}
		if (unit == null || unit.value == null || origin == null || origin.value == null) {
			throw new Undetermined("interval scale '" + scale.name + "' is not supported");
		}
		Quantity step = asQuantity(evaluator.constant(unit.value.expr, unit), scale);
		// The named zero point is read from its own expression: as a feature it would fail the dimension check.
		Element stated = origin.value.expr.ref == null ? null : origin.value.expr.ref.target;
		if (stated == null || stated.value == null) stated = origin;
		Quantity zero = asQuantity(evaluator.constant(stated.value.expr, stated), scale);
		return new Scale(step, zero.value());
	}

	/** The size of one of the unit in coherent base units. */
	Quantity of(Element unit) {
		Quantity result = anchors().get(unit);
		if (result == null) result = known.get(unit);
		if (result != null) return result;
		if (pending.put(unit, true) != null) throw new Undetermined("unit '" + unit.name + "' is defined by itself");
		try {
			result = define(unit);
			known.put(unit, result);
			return result;
		} finally {
			pending.remove(unit);
		}
	}

	private Quantity define(Element unit) {
		Element conversion = member(unit, "unitConversion");
		if (conversion != null) return converted(unit, conversion);
		if (unit.value != null) return asQuantity(evaluator.constant(unit.value.expr, unit), unit);
		Dimension dimension = ofUnitType(unit);
		if (dimension != null && dimension.isOne()) return Quantity.of(1);
		// A simple unit unrelated to the base units measures its own quantity.
		return new Quantity(1, Dimension.of(unit.name, 1));
	}

	private Quantity converted(Element unit, Element conversion) {
		Element reference = member(conversion, "referenceUnit");
		if (reference == null || reference.value == null) {
			throw new Undetermined("unit '" + unit.name + "' has an incomplete conversion");
		}
		Quantity base = asQuantity(evaluator.constant(reference.value.expr, reference), unit);
		double factor = unit.correctedFactor != null ? unit.correctedFactor : factor(conversion).value();
		return Quantity.finite(base.value() * factor, base.dimension());
	}

	private Quantity factor(Element conversion) {
		Element factor = member(conversion, "conversionFactor");
		if (factor != null && factor.value != null) {
			return asQuantity(evaluator.constant(factor.value.expr, factor), factor);
		}
		Element prefix = member(conversion, "prefix");
		if (prefix != null && prefix.value != null && prefix.value.expr.ref != null
				&& prefix.value.expr.ref.target != null) {
			Element scale = member(prefix.value.expr.ref.target, "conversionFactor");
			if (scale != null && scale.value != null) {
				return asQuantity(evaluator.constant(scale.value.expr, scale), scale);
			}
		}
		throw new Undetermined("a unit conversion has no factor");
	}

	private static Quantity asQuantity(Object value, Element of) {
		if (value instanceof Quantity q) return q;
		throw new Undetermined("unit '" + of.name + "' has no numeric definition");
	}

	private static Element member(Element owner, String name) {
		for (Element child : owner.children) {
			if (name.equals(child.name)) return child;
		}
		return null;
	}

	/** The SI base units, as the library's system of units lists them. */
	private Map<Element, Quantity> anchors() {
		if (anchors != null) return anchors;
		anchors = new IdentityHashMap<>();
		Element system = resolver.find("SI::si");
		Element list = system == null ? null : member(system, "baseUnits");
		if (list == null || list.value == null) return anchors;
		List<Expr> units = list.value.expr.kind == Expr.Kind.SEQUENCE ? list.value.expr.args : List.of(list.value.expr);
		for (Expr entry : units) {
			Element unit = entry.ref == null ? null : entry.ref.target;
			if (unit == null) continue;
			Dimension dimension = ofUnitType(unit);
			if (dimension == null) continue;
			anchors.put(unit, new Quantity(1, dimension));
			// The kilogram is a prefixed gram: the gram is anchored through it.
			Element conversion = member(unit, "unitConversion");
			Element reference = conversion == null ? null : member(conversion, "referenceUnit");
			if (reference != null && reference.value != null && reference.value.expr.ref != null
					&& reference.value.expr.ref.target != null) {
				anchors.put(reference.value.expr.ref.target, new Quantity(1 / factor(conversion).value(), dimension));
			}
		}
		return anchors;
	}

	/** Dimension declared by the power factors of the unit definitions typing a unit, or null. */
	private Dimension ofUnitType(Element typed) {
		for (Element type : resolver.generals(typed)) {
			Dimension found = powerFactors(type, 0);
			if (found != null) return found;
		}
		return null;
	}

	private Dimension powerFactors(Element type, int level) {
		if (level > 8 || !type.isDefinition()) return null;
		if ("DimensionOneUnit".equals(type.name)) return Dimension.ONE;
		Map<String, Double> exponents = new HashMap<>();
		for (Element child : type.children) {
			if (child.types.stream().noneMatch(t -> t.simpleName().equals("QuantityPowerFactor"))) continue;
			Element quantity = member(child, "quantity");
			Element exponent = member(child, "exponent");
			if (quantity == null || exponent == null || quantity.value == null || exponent.value == null) continue;
			Object power = evaluator.constant(exponent.value.expr, exponent);
			if (power instanceof Quantity q) {
				exponents.merge(quantity.value.expr.ref.simpleName(), q.value(), Double::sum);
			}
		}
		if (!exponents.isEmpty()) {
			Dimension result = Dimension.ONE;
			for (Map.Entry<String, Double> e : exponents.entrySet()) {
				result = result.times(Dimension.of(e.getKey(), e.getValue()), 1);
			}
			return result;
		}
		for (Element general : resolver.generals(type)) {
			Dimension found = powerFactors(general, level + 1);
			if (found != null) return found;
		}
		return null;
	}

	/** The dimension a feature typed by a quantity value must have, or null when it is not one. */
	Dimension ofQuantityFeature(Element feature) {
		if (quantityType == null) quantityType = resolver.find("Quantities::TensorQuantityValue");
		if (quantityType == null || !resolver.conforms(feature, quantityType)) return null;
		return declaredDimension(feature, 0);
	}

	private Dimension declaredDimension(Element element, int level) {
		if (level > 8) return null;
		Element mRef = member(element, "mRef");
		if (mRef != null) {
			Dimension found = ofUnitType(mRef);
			if (found != null) return found;
		}
		for (Element general : resolver.generals(element)) {
			Dimension found = declaredDimension(general, level + 1);
			if (found != null) return found;
		}
		return null;
	}
}
