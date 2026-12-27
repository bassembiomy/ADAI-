package com.adia.sysmlv2.eval;

import java.util.List;

import com.adia.sysmlv2.model.Element;

/** Values as they appear in API replies. */
public final class Values {
	private Values() {
	}

	/** Numbers are reported in coherent base units. */
	public static Object json(Object value) {
		if (value instanceof Quantity q) {
			double v = q.value();
			return v == Math.rint(v) && Math.abs(v) < 1e15 ? (Object) (long) v : (Object) v;
		}
		if (value instanceof List<?> list) return list.stream().map(Values::json).toList();
		if (value instanceof Instance i) return i.element.name;
		if (value instanceof Element e) return e.name;
		return value;
	}

	public static String unit(Object value) {
		return value instanceof Quantity q && !q.dimension().isOne() ? q.dimension().inBaseUnits() : null;
	}
}
