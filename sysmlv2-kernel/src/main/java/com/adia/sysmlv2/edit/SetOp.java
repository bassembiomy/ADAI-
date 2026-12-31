package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.edit.fields.Writers;
import com.adia.sysmlv2.form.Forms;
import com.adia.sysmlv2.form.Inherited;
import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.resolve.Workspace;
import com.adia.sysmlv2.validate.Advice;
import com.adia.sysmlv2.validate.Validator;

/**
 * Changes one field of an element, or the whole body. What holds for every field is decided here: the value has the
 * shape of the field of the form, a field that is off stays, the text parses and the model gets no new error. The
 * classes in {@code edit.fields} only say which text changes.
 */
final class SetOp {
	private final EditContext context;
	private Element element;
	private String text;
	private String file;
	private Object value;

	SetOp(EditContext context) {
		this.context = context;
	}

	private void select(Map<?, ?> op) {
		element = context.target(op, "id");
		text = element.file.text;
		file = element.file.path;
	}

	EditResult run(Map<?, ?> op) {
		select(op);
		String field = Edits.requiredString(op, "field");
		try {
			return set(field, op.get("value"));
		} catch (ApiException e) {
			Map<String, Object> details = new LinkedHashMap<>(e.details);
			details.put("field", field);
			throw new ApiException(e.status, e.code, e.getMessage(), details, e.extra);
		}
	}

	private EditResult set(String field, Object raw) {
		// The entries of 'From the definition' are fields of their own that the form does not list.
		if (field.startsWith(Inherited.FIELD)) {
			value = string(raw);
			return written(field, value);
		}
		Map<?, ?> shown = shown(field);
		// A requirement's condition is a member of its own, set by the old name.
		boolean condition = shown == null && field.equals("expression") && (element.metaclass.startsWith("Requirement")
				|| element.metaclass.startsWith("Concern") || element.metaclass.startsWith("Viewpoint"));
		if (shown == null && !condition) {
			throw Edits.invalid("The " + element.metaclass + (element.name == null ? "" : " '" + element.name + "'")
					+ " has no field '" + field + "'");
		}
		Object value = shaped(condition ? "expression" : (String) shown.get("kind"), field, shown, raw);
		if (shown != null && Boolean.FALSE.equals(shown.get("enabled"))) {
			if (Objects.equals(value, shown.get("value"))) return finish(context.before, element);
			String reason = (String) shown.get("reason");
			throw off("'" + shown.get("label") + "' cannot be changed here. " + reason, reason);
		}
		if (shown != null && Boolean.TRUE.equals(shown.get("required")) && empty(value)) {
			String label = shown.get("label").toString().toLowerCase(java.util.Locale.ROOT);
			throw Edits.invalid("The " + label + " cannot be left empty, the notation needs it here");
		}
		if (field.equals("name") && element.nameStart >= 0 && !empty(value)) {
			return renamed(new RenameOp(context).rename(element, value.toString()));
		}
		if (field.equals("shortName") && element.shortNameStart >= 0 && !empty(value)) {
			return renamed(new RenameOp(context).shortName(element, value.toString()));
		}
		this.value = value;
		return written(field, value);
	}

	/** The field of the element's form with this name, or null. */
	private Map<?, ?> shown(String name) {
		Map<String, Object> form = Forms.of(context.before.workspace, element.id);
		for (Object section : (List<?>) form.get("sections")) {
			for (Object field : (List<?>) ((Map<?, ?>) section).get("fields")) {
				if (name.equals(((Map<?, ?>) field).get("name"))) return (Map<?, ?>) field;
			}
		}
		return null;
	}

	private static ApiException off(String message, String reason) {
		return new ApiException(422, "INVALID_EDIT", message,
				Map.of("reason", reason, "fix", "Change what the reason names first, or leave this field as it is."),
				Map.of());
	}

	private static boolean empty(Object value) {
		return value == null || "".equals(value) || value instanceof List<?> list && list.isEmpty();
	}

	/** The value as the writers get it: text, a boolean or a list; composite values are left to their writers. */
	private static Object shaped(String kind, String field, Map<?, ?> shown, Object raw) {
		switch (kind) {
			case "bool" -> {
				if (raw instanceof Boolean yes) return yes;
				if (raw == null || "".equals(raw) || "false".equals(raw)) return false;
				if ("true".equals(raw)) return true;
				throw Edits.invalid("'" + field + "' is yes or no, written true or false");
			}
			case "references" -> {
				List<?> list = empty(raw) ? List.of() : raw instanceof List<?> many ? many : List.of(raw);
				for (Object item : list) {
					boolean ref = item instanceof String || item instanceof Map<?, ?> map
							&& (map.get("name") instanceof String || map.get("targetId") instanceof String);
					if (!ref) throw Edits.invalid("'" + field + "' takes elements, each with a name or a targetId");
				}
				Object max = shown.get("max");
				if (max instanceof Number n && list.size() > n.intValue()) {
					throw Edits.invalid("'" + field + "' takes at most " + n + " element");
				}
				return list;
			}
			case "expressions" -> {
				List<?> list = empty(raw) ? List.of() : raw instanceof List<?> many ? many : List.of(raw);
				if (!list.stream().allMatch(String.class::isInstance)) {
					throw Edits.invalid("'" + field + "' takes a list of expressions, each as text");
				}
				return list;
			}
			case "members" -> throw Edits.invalid("'" + field + "' is changed by creating and deleting members");
			case "ends" -> {
				if (raw != null && !(raw instanceof List<?>)) throw Edits.invalid("'ends' takes a list of ends");
				return raw;
			}
			case "payload", "trigger", "action" -> {
				return raw;
			}
			default -> {
				String written = string(raw);
				if (kind.equals("choice")) requireOffered(shown, written);
				return written;
			}
		}
	}

	private static void requireOffered(Map<?, ?> shown, String written) {
		if (!(shown.get("choices") instanceof List<?> choices)) return;
		List<Object> values = new ArrayList<>(choices.stream().map(c -> (Object) ((Map<?, ?>) c).get("value")).toList());
		if (values.contains(written)) return;
		values.remove("");
		throw Edits.invalid("'" + written + "' is not offered for " + shown.get("label") + "; choose one of "
				+ String.join(", ", values.stream().map(Object::toString).toList()));
	}

	/** Field values are text; null clears; booleans and numbers are taken literally. */
	private static String string(Object raw) {
		if (raw == null) return "";
		if (raw instanceof String s) return s.strip();
		if (raw instanceof Boolean || raw instanceof Number) return raw.toString();
		throw Edits.invalid("'value' must be text");
	}

	/** Applies what the writer of the field splices and checks the result. */
	private EditResult written(String field, Object value) {
		FieldWriter writer = Writers.of(field);
		if (writer == null) throw Edits.invalid("The field '" + field + "' cannot be written");
		for (int qualification = 0; qualification <= 1; qualification++) {
			FieldEdit edit = new FieldEdit(context, element, field, value, qualification);
			Snapshot after = context.apply(writer.write(edit));
			Element now = after.all.get(context.before.ordinal(element));
			EditContext.requireUnchanged(context.before, element, after, now);
			if (edit.resolvedWithin(now)) return finish(after, now);
		}
		throw Edits.refused("UNRESOLVED", "a chosen element cannot be referenced from here");
	}

	/** The reply: the element after the edit and the ids that changed. */
	private EditResult finish(Snapshot after, Element now) {
		requireNoNewError(after.workspace, now);
		Map<Element, Element> pairs = new IdentityHashMap<>();
		if (after.all.size() == context.before.all.size()) References.pair(context.before.all, after.all, pairs);
		else pairs.put(element, now);
		Map<String, String> idMap = References.idMap(pairs, context.before);
		return new EditResult(after.files, after.workspace, null, idMap.isEmpty() ? null : idMap, now.id);
	}

	private EditResult renamed(EditResult result) {
		String id = result.idMap().getOrDefault(element.id, element.id);
		Element now = result.workspace().elements.stream().filter(e -> id.equals(e.id)).findFirst().orElse(null);
		requireNoNewError(result.workspace(), now);
		return new EditResult(result.files(), result.workspace(), null, result.idMap(), id);
	}

	/**
	 * Refuses a change that brings an error the validator did not report before. A name that is not found is kept and
	 * reported, as in the text, as long as it is one of the element that was changed.
	 */
	private void requireNoNewError(Workspace after, Element now) {
		List<Diagnostic> had = errors(context.before.workspace);
		List<Diagnostic> has = errors(after);
		Map<String, Integer> count = new HashMap<>();
		had.forEach(d -> count.merge(d.code(), 1, Integer::sum));
		for (Diagnostic d : has) {
			if (d.code().equals("UNRESOLVED") && within(d.element(), now) && asked(d)) continue;
			if (count.merge(d.code(), -1, Integer::sum) >= 0) continue;
			Diagnostic cause = has.stream().filter(x -> x.code().equals(d.code())
					&& had.stream().noneMatch(y -> y.message().equals(x.message()))).findFirst().orElse(d);
			Advice.Entry advice = Advice.of(cause.code());
			throw new ApiException(422, "INVALID_MODEL", cause.message(), Map.of("reason", advice.reason(), "fix",
					cause.fix() != null ? cause.fix() : advice.fix()), Map.of());
		}
	}

	/** True for an unknown name that the value itself wrote, not one that the change left behind. */
	private boolean asked(Diagnostic d) {
		int from = d.message().indexOf('\'');
		int to = d.message().lastIndexOf('\'');
		return from < 0 || to <= from || String.valueOf(value).contains(d.message().substring(from + 1, to));
	}

	private static boolean within(Element e, Element root) {
		for (Element at = e; at != null; at = at.owner) {
			if (at == root) return true;
		}
		return e == null;
	}

	/** The errors of a workspace, whose diagnostics stay as they were. */
	static List<Diagnostic> errors(Workspace workspace) {
		List<Diagnostic> kept = new ArrayList<>(workspace.diagnostics);
		Validator.validate(workspace);
		List<Diagnostic> found = workspace.diagnostics.stream().filter(d -> d.severity().equals("error")).toList();
		workspace.diagnostics.clear();
		workspace.diagnostics.addAll(kept);
		return found;
	}

	/* ---- bodies ---- */

	EditResult replaceBody(Map<?, ?> op) {
		select(op);
		if (!(op.get("text") instanceof String body)) throw Edits.invalid("'text' must be a string");
		List<Splice> splices;
		if (element.bodyStart >= 0) {
			splices = List.of(new Splice(file, element.bodyStart, element.bodyEnd, body));
		} else {
			int at = Places.headEnd(element);
			splices = List.of(new Splice(file, at, at + 1, " {" + body + "}"));
		}
		Snapshot after = context.apply(splices);
		Element now = after.all.get(context.before.ordinal(element));
		if (now.bodyStart < 0 || now.bodyEnd - now.bodyStart != body.length()) {
			throw Edits.invalid("the text does not stay inside the body");
		}
		EditContext.requireUnchanged(context.before, element, after, now);
		return EditContext.result(after, null, null);
	}
}
