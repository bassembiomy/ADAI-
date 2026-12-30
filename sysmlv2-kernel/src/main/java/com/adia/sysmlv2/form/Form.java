package com.adia.sysmlv2.form;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.edit.Places;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.resolve.Workspace;

/**
 * The form of one element while its field groups fill it. A draft is an element still to be made: it has an owner and
 * a metaclass and nothing written.
 */
final class Form {
	/** The sections after 'general' and 'definition' and the member groups, with their titles. */
	private static final String[][] LAST = { { "modifiers", "Characteristics" }, { "relations", "More relationships" },
			{ "metadata", "Metadata and notes" } };

	final Workspace workspace;
	final Element element;
	final boolean draft;
	private final Map<String, List<Field>> sections = new LinkedHashMap<>();
	private final Map<String, String> titles = new LinkedHashMap<>();
	private final Map<String, Boolean> open = new LinkedHashMap<>();

	Form(Workspace workspace, Element element, boolean draft) {
		this.workspace = workspace;
		this.element = element;
		this.draft = draft;
		section("general", "General", true);
		section("definition", "Definition", element.isFeature());
	}

	private void section(String id, String title, boolean isOpen) {
		sections.put(id, new ArrayList<>());
		titles.put(id, title);
		open.put(id, isOpen);
	}

	private Field last;

	/** The field of this name, or null. */
	Field field(String name) {
		return sections.values().stream().flatMap(List::stream).filter(f -> f.name.equals(name)).findFirst().orElse(null);
	}

	Field lastAdded() {
		return last;
	}

	Field add(String section, String name, String kind, Object value) {
		Field field = new Field(name, kind, value);
		last = field;
		if (!sections.containsKey(section)) {
			for (String[] last : LAST) {
				if (last[0].equals(section)) section(section, last[1], false);
			}
		}
		sections.get(section).add(field);
		if (kind.equals("expression") && !draft) {
			Places.Place place = Places.of(element, name);
			if (place != null) {
				field.set("place", Json.object("file", place.file(), "start", place.start(), "end", place.end(), "prefix",
						place.prefix(), "suffix", place.suffix()));
			}
		}
		return field;
	}

	/** Turns off the fields that match, apart from the member groups. */
	void disable(java.util.function.Predicate<Field> which, String reason) {
		sections.values().forEach(list -> list.stream().filter(f -> !f.kind.equals("members")).filter(which)
				.forEach(f -> f.disable(reason)));
	}

	/** A section of its own for one group of members. */
	Field members(String name, String title, boolean isOpen, List<Object> value) {
		section(name, title, isOpen);
		return add(name, name, "members", value);
	}

	List<Object> json(String readOnlyReason) {
		List<String> order = new ArrayList<>(sections.keySet());
		for (String[] last : LAST) {
			if (order.remove(last[0])) order.add(last[0]);
		}
		List<Object> out = new ArrayList<>();
		for (String id : order) {
			List<Field> fields = sections.get(id);
			if (fields.isEmpty()) continue;
			if (readOnlyReason != null) fields.forEach(f -> f.disable(readOnlyReason));
			boolean isOpen = open.get(id) || id.equals("definition") && fields.stream().anyMatch(f -> !empty(f.value));
			out.add(Json.object("id", id, "title", titles.get(id), "open", isOpen, "fields",
					fields.stream().map(Field::json).toList()));
		}
		return out;
	}

	private static boolean empty(Object value) {
		return value == null || "".equals(value) || Boolean.FALSE.equals(value)
				|| value instanceof List<?> list && list.isEmpty();
	}

	/* ---- values ---- */

	static Map<String, Object> ref(Ref ref) {
		Map<String, Object> out = Json.object("name", ref.text, "targetId", ref.target == null ? null : ref.target.id);
		if (ref.conjugated) out.put("conjugated", true);
		return out;
	}

	static List<Object> refs(List<Ref> refs) {
		return new ArrayList<>(refs.stream().map(Form::ref).toList());
	}
}
