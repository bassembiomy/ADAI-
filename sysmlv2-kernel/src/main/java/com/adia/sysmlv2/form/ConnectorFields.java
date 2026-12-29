package com.adia.sysmlv2.form;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.model.Element;

/** The ends of connectors, successions and transitions, and what a flow carries. */
final class ConnectorFields {
	private ConnectorFields() {
	}

	static void read(Form form) {
		Element e = form.element;
		if (!Facts.isConnector(e)) return;
		ends(form, e);
		if (Facts.isFlow(e)) payload(form, e);
	}

	private static void ends(Form form, Element e) {
		List<Object> ends = new ArrayList<>();
		for (Element.End end : e.ends) {
			if (end.role.equals("source") || end.role.equals("target") || end.role.equals("end")) ends.add(value(end));
		}
		boolean binary = Facts.isBinding(e) || Facts.isSuccession(e) || Facts.isTransition(e) || Facts.isFlow(e);
		List<String> roles = Facts.isBinding(e) ? List.of("First", "Second") : List.of("From", "To");
		Field field = form.add("general", "ends", "ends", ends)
				.text(Facts.isBinding(e) ? "Equal features" : "Connects", binary
						? "The two things this runs between, in that order."
						: "The things this links; two or more of them.")
				.count(binary || !ends.isEmpty() ? 2 : 0, binary ? 2 : null).set("roles", roles);
		field.disableUnless(!Facts.declaresTarget(e),
				"The step this leads to is declared right here; it starts at the step before.");
		if (Facts.isBinding(e) || Facts.isSuccession(e) || Facts.isTransition(e)) field.required();
		else field.ask();
	}

	private static Map<String, Object> value(Element.End end) {
		Object feature = null;
		if (end.ref != null) {
			feature = Form.ref(end.ref);
		} else if (end.element != null) {
			feature = Json.object("name", NameFields.text(end.element.name), "targetId", end.element.id);
		}
		Map<String, Object> out = Json.object("role", end.role, "feature", feature);
		if (end.name != null) out.put("name", end.name);
		if (end.multiplicity != null) out.put("multiplicity", end.multiplicity.text);
		// Taken from the step before, as in 'then x;': nothing of it is written here.
		if (end.start < 0) out.put("implicit", true);
		return out;
	}

	private static void payload(Form form, Element e) {
		Element payload = e.children.stream()
				.filter(c -> "payload".equals(c.role) || c.metaclass.equals("PayloadFeature")).findFirst().orElse(null);
		Map<String, Object> value = null;
		if (payload != null) {
			value = new LinkedHashMap<>();
			if (payload.declaredName != null) value.put("name", payload.declaredName);
			value.put("type", payload.types.isEmpty() ? null : Form.ref(payload.types.get(0)));
			if (payload.multiplicity != null) value.put("multiplicity", payload.multiplicity.text);
		}
		form.add("general", "payload", "payload", value)
				.text("Carries", "What moves along the flow: its type and, if wanted, a name and how many.");
	}
}
