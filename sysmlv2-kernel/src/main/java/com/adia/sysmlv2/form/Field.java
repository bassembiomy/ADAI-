package com.adia.sysmlv2.form;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** One field of the property form; built up, then turned into its JSON shape. */
final class Field {
	final String name;
	final String kind;
	Object value;
	private final Map<String, Object> more = new LinkedHashMap<>();
	private String label;
	private String help;
	private String reason;

	Field(String name, String kind, Object value) {
		this.name = name;
		this.kind = kind;
		this.value = value;
	}

	Field text(String label, String help) {
		this.label = label;
		this.help = help;
		return this;
	}

	/** Why the field cannot be used now; the first reason given stays. */
	Field disable(String why) {
		if (reason == null) reason = why;
		return this;
	}

	Field disableUnless(boolean usable, String why) {
		return usable ? this : disable(why);
	}

	/** A choice of [value, label]; the current value is offered even if it is not among them. */
	Field choices(String... valuesAndLabels) {
		List<Object> choices = new ArrayList<>();
		boolean known = false;
		for (int i = 0; i < valuesAndLabels.length; i += 2) {
			known |= valuesAndLabels[i].equals(value);
			choices.add(Map.of("value", valuesAndLabels[i], "label", valuesAndLabels[i + 1]));
		}
		if (!known && value != null) choices.add(Map.of("value", value, "label", value.toString()));
		more.put("choices", choices);
		return this;
	}

	Field refers(List<String> metaclasses) {
		more.put("refers", new LinkedHashMap<>(Map.of("metaclasses", metaclasses)));
		return this;
	}

	@SuppressWarnings("unchecked")
	Field conjugable() {
		((Map<String, Object>) more.get("refers")).put("conjugable", true);
		return this;
	}

	/** How many references or ends; max null stands for any number. */
	Field count(int min, Integer max) {
		more.put("min", min);
		more.put("max", max);
		return this;
	}

	Object detail(String key) {
		return more.get(key);
	}

	Field set(String key, Object detail) {
		if (detail != null) more.put(key, detail);
		return this;
	}

	/** Cannot be left out of the notation, so creation asks for it. */
	Field required() {
		more.put("required", true);
		return ask();
	}

	/** Shown when the element is created. */
	Field ask() {
		more.put("ask", true);
		return this;
	}

	Field open(boolean isOpen, String meaning) {
		return isOpen ? set("open", meaning) : this;
	}

	Map<String, Object> json() {
		Map<String, Object> out = new LinkedHashMap<>();
		out.put("name", name);
		out.put("label", label);
		out.put("help", help);
		out.put("kind", kind);
		out.put("value", value);
		out.put("enabled", reason == null);
		if (reason != null) out.put("reason", reason);
		out.putAll(more);
		return out;
	}
}
