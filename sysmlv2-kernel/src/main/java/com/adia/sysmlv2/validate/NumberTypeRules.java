package com.adia.sysmlv2.validate;

import java.util.Collections;
import java.util.Comparator;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.adia.sysmlv2.eval.Dimension;
import com.adia.sysmlv2.eval.Evaluator;
import com.adia.sysmlv2.form.QuantityCatalogue;
import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.Repair;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Workspace;
import com.adia.sysmlv2.syntax.Parsers;

/**
 * An attribute typed by a plain number whose value has a unit, or which has no value and is given to a quantity. The
 * repair types it by the quantity of that unit.
 */
final class NumberTypeRules extends Rules {
	/** Where several quantities share a dimension, the usual one. */
	private static final List<String> USUAL = List.of("LengthValue", "MassValue", "DurationValue",
			"ElectricCurrentValue", "ThermodynamicTemperatureValue", "AmountOfSubstanceValue",
			"LuminousIntensityValue", "AreaValue", "VolumeValue", "SpeedValue", "AccelerationValue", "ForceValue",
			"PressureValue", "EnergyValue", "PowerValue", "FrequencyValue", "ElectricChargeValue",
			"ElectricPotentialValue", "CapacitanceValue", "ResistanceValue", "InductanceValue", "MagneticFluxValue",
			"MagneticFluxDensityValue");

	private final Evaluator evaluator;
	private final Set<Element> reported = Collections.newSetFromMap(new IdentityHashMap<>());
	private Map<Element, List<Element>> quantities;

	NumberTypeRules(Workspace workspace) {
		super(workspace);
		evaluator = new Evaluator(workspace.resolver, null);
	}

	void run() {
		for (Element e : workspace.elements) {
			if (e.value == null || !plain(e)) continue;
			Dimension dimension = evaluator.valueDimension(e);
			if (dimension != null) report(e, dimension, writtenUnit(e.value.expr), "its value");
		}
		for (Element e : workspace.elements) {
			if (e.value == null) continue;
			Expr x = e.value.expr;
			if (x.kind != Expr.Kind.NAME && x.kind != Expr.Kind.CHAIN || x.ref.target == null) continue;
			Element number = x.ref.target;
			if (number.isLibrary || number.value != null || !plain(number)) continue;
			Dimension dimension = evaluator.quantityDimension(e);
			if (dimension != null) report(number, dimension, null, "it is given to " + label(e) + ", which");
		}
	}

	/** True for an attribute written with a type that is a number without a unit. */
	private boolean plain(Element e) {
		if (!e.metaclass.equals("AttributeUsage") || e.types.size() != 1) return false;
		Element type = e.types.get(0).target;
		Element number = workspace.resolver.find("ScalarValues::NumericalValue");
		Element quantity = workspace.resolver.find("Quantities::TensorQuantityValue");
		return type != null && number != null && quantity != null && workspace.resolver.conforms(type, number)
				&& !workspace.resolver.conforms(e, quantity);
	}

	private static String writtenUnit(Expr x) {
		if (x.kind != Expr.Kind.QUANTITY) return null;
		Ref unit = x.args.get(1).ref;
		return unit == null ? null : unit.simpleName();
	}

	private void report(Element number, Dimension dimension, String unit, String what) {
		if (!reported.add(number)) return;
		Element quantity = quantity(dimension, unit);
		if (unit == null) unit = quantity == null ? dimension.toString() : symbol(quantities.get(quantity).get(0));
		Ref type = number.types.get(0);
		String name = type.simpleName();
		String article = "AEIOU".indexOf(name.charAt(0)) >= 0 ? "an " : "a ";
		List<Repair> repairs = List.of();
		String text = quantity == null ? null : written(quantity, number);
		if (text != null) {
			repairs = List.of(Repair.replace("Give " + label(number) + " the type '" + text + "'", number.file,
					type.start(), type.end(), text));
		}
		workspace.diagnostics.add(new Diagnostic("warning", "NUMBER_FOR_QUANTITY",
				label(number) + " is " + article + name + ", but " + what + " has the unit " + unit, number.file,
				type.start(), type.end(), number, null, repairs));
	}

	/** The quantity of the library measured in units of the dimension, the usual one first; null if none. */
	private Element quantity(Dimension dimension, String unit) {
		if (quantities == null) quantities = QuantityCatalogue.unitsByDefinition(workspace.library);
		// A temperature on the Celsius scale is usually meant as one.
		if (unit != null && unit.startsWith("°C")) {
			Element celsius = quantities.keySet().stream().filter(q -> q.name.equals("CelsiusTemperatureValue"))
					.findFirst().orElse(null);
			if (celsius != null) return celsius;
		}
		return quantities.keySet().stream()
				.filter(q -> dimension.equals(evaluator.unitDimension(quantities.get(q).get(0))))
				.min(Comparator.<Element>comparingInt(q -> USUAL.contains(q.name) ? USUAL.indexOf(q.name) : USUAL.size())
						.thenComparingInt(q -> q.name.length()).thenComparing(q -> q.name))
				.orElse(null);
	}

	private static String symbol(Element unit) {
		return unit.declaredShortName != null ? unit.declaredShortName : unit.name;
	}

	/** How to write the definition as the type of the attribute, or null. */
	private String written(Element definition, Element attribute) {
		for (String text : new String[] { definition.name, "ISQ::" + definition.name, definition.qualifiedName }) {
			Ref ref = Parsers.reference(new SourceFile(attribute.file.path, text));
			if (ref != null && workspace.resolver.resolve(ref, attribute.owner, attribute) == definition) return text;
		}
		return null;
	}
}
