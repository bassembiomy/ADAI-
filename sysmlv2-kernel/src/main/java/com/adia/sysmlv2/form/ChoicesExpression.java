package com.adia.sysmlv2.form;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.model.Element;

/** The parts of an expression that are not features: values, functions, units and signs in words. */
final class ChoicesExpression {
	/** Label, sign, priority (higher binds tighter) and number of operands; the order of the parser. */
	private static final Object[][] SIGNS = { { "is", "==", 5 }, { "is not", "!=", 5 }, { "is less than", "<", 6 },
			{ "is greater than", ">", 6 }, { "is at most", "<=", 6 }, { "is at least", ">=", 6 }, { "plus", "+", 7 },
			{ "minus", "-", 7 }, { "times", "*", 8 }, { "divided by", "/", 8 }, { "to the power of", "**", 9 },
			{ "and", "and", 4 }, { "or", "or", 2 }, { "either or", "xor", 3 }, { "not", "not", 10 },
			{ "implies", "implies", 1 } };

	/** The functions of the standard library that the evaluator computes and that take one operand or a list. */
	private static final String[][] FUNCTIONS = {
			{ "NumericalFunctions::sum", "The values added up" }, { "RealFunctions::max", "The largest value" },
			{ "RealFunctions::min", "The smallest value" }, { "RealFunctions::abs", "The value without its sign" },
			{ "RealFunctions::sqrt", "The square root" }, { "RealFunctions::floor", "Rounded down" },
			{ "RealFunctions::round", "Rounded to the nearest whole number" },
			{ "SequenceFunctions::size", "How many values there are" },
			{ "SequenceFunctions::isEmpty", "Whether there is no value" },
			{ "SequenceFunctions::notEmpty", "Whether there is a value" },
			{ "ControlFunctions::allTrue", "Whether all are true" },
			{ "ControlFunctions::anyTrue", "Whether one is true" }, { "TrigFunctions::sin", "Sine" },
			{ "TrigFunctions::cos", "Cosine" }, { "TrigFunctions::tan", "Tangent" },
			{ "TrigFunctions::arcsin", "Arc sine" }, { "TrigFunctions::arccos", "Arc cosine" },
			{ "TrigFunctions::arctan", "Arc tangent" } };

	static final List<String> UNITS = List.of("kg", "m", "s", "V", "A", "K", "N", "J", "W", "Pa", "Hz", "g", "mm",
			"km", "min", "h", "mol", "cd", "C", "Ω", "F", "H", "T", "Wb", "S", "rad", "L", "°C", "t", "cm", "ms", "kN",
			"MPa", "kW", "kWh", "m/s", "km/h", "m/s²", "N⋅m", "m²", "m³");

	private ChoicesExpression() {
	}

	static List<Object> operators() {
		List<Object> out = new ArrayList<>();
		for (Object[] sign : SIGNS) {
			Map<String, Object> item = Choices.item((String) sign[0], (String) sign[1], null, "", false);
			item.put("priority", sign[2]);
			item.put("operands", sign[1].equals("not") ? 1 : 2);
			out.add(item);
		}
		return out;
	}

	static List<Object> functions(ChoicesScope scope) {
		List<Object> out = new ArrayList<>();
		for (String[] function : FUNCTIONS) {
			Element found = scope.resolver.find(function[0]);
			if (found == null) continue;
			String insert = scope.name(found, scope.scope);
			if (insert != null) out.add(Choices.item(found.name, insert, found.id, function[1], false));
		}
		return out;
	}

	/** The units of the quantity, when one is expected, and behind them the common ones. */
	static List<Object> units(ChoicesScope scope, QuantityCatalogue.Entry quantity) {
		Map<Element, Object> out = new LinkedHashMap<>();
		if (quantity != null) {
			for (QuantityCatalogue.Unit unit : quantity.units()) {
				out.put(unit.element(), unit(scope, unit.plain(), unit.element()));
			}
		}
		for (String unit : UNITS) {
			Element found = scope.resolver.find("SI::" + unit);
			if (found != null) out.putIfAbsent(found, unit(scope, unit, found));
		}
		return new ArrayList<>(out.values());
	}

	/** Written by the symbol: 'SI::kg', or 'kg' where SI is imported. */
	private static Object unit(ChoicesScope scope, String unit, Element found) {
		String symbol = ChoicesScope.written(unit, scope.scope);
		com.adia.sysmlv2.model.Ref ref = new com.adia.sysmlv2.model.Ref();
		ref.segments.add(new com.adia.sysmlv2.model.Ref.Segment(unit, 0, 0, false));
		boolean bare = scope.resolver.resolve(ref, scope.scope, scope.self) == found;
		return Choices.item(unit, bare ? symbol : "SI::" + symbol, found.id, found.name, false);
	}

	/** true, false and the values of the lists of the model. */
	static List<Object> values(ChoicesScope scope, Element expected) {
		List<Object> out = new ArrayList<>();
		out.add(Choices.item("true", "true", null, "Truth value", false));
		out.add(Choices.item("false", "false", null, "Truth value", false));
		for (Element list : scope.workspace.elements) {
			if (list.metaclass.equals("EnumerationDefinition") && list != expected) out.addAll(valuesOf(scope, list));
		}
		return out;
	}

	/** The values of one list, written with its name: a value alone is not visible outside the list. */
	static List<Object> valuesOf(ChoicesScope scope, Element list) {
		List<Object> out = new ArrayList<>();
		String prefix = scope.name(list, scope.scope);
		if (prefix == null) return out;
		for (Element literal : list.children) {
			if (!literal.metaclass.equals("EnumerationUsage") || literal.name == null) continue;
			out.add(Choices.item(literal.name, prefix + "::" + ChoicesScope.written(literal.name, list), literal.id,
					"Value of " + list.name, false));
		}
		return out;
	}

	/** The list an element takes its value from; null when it is defined by something else. */
	static Element listOf(ChoicesScope scope, Element element) {
		List<Element> pending = new ArrayList<>(List.of(element));
		for (int i = 0; i < pending.size() && i < 60; i++) {
			Element at = pending.get(i);
			if (at.metaclass.equals("EnumerationDefinition")) return at;
			for (Element general : scope.resolver.generals(at)) {
				if (!pending.contains(general)) pending.add(general);
			}
		}
		return null;
	}

	/** '@Safety': true for what carries the metadata. */
	static List<Object> classifications(ChoicesScope scope) {
		List<Object> out = new ArrayList<>();
		for (Element type : scope.workspace.elements) {
			if (!type.metaclass.equals("MetadataDefinition")) continue;
			String name = scope.name(type, scope.scope);
			if (name != null) out.add(Choices.item("has " + type.name, "@" + name, type.id, "Carries " + type.name, false));
		}
		return out;
	}
}
