package com.adia.sysmlv2.form;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;

import com.adia.sysmlv2.eval.ModelEvaluator;
import com.adia.sysmlv2.model.Element;

/**
 * The fields that lead through the requirement loop: what a usage gets from its definition, what satisfies and
 * verifies a requirement, and where a definition is used. All are derived, so the fields themselves are not set.
 */
final class LoopFields {
	private static final String DERIVED = "It follows from the model; change its entries or the elements themselves.";

	private LoopFields() {
	}

	static void read(Form form) {
		if (form.draft) return;
		Element e = form.element;
		inherited(form, e);
		if (e.role == null && (e.metaclass.equals("RequirementUsage") || e.metaclass.equals("ConcernUsage")
				|| e.metaclass.equals("ViewpointUsage"))) {
			links(form, "satisfiedBy", "Satisfied by", "What is stated to meet it.", satisfiers(form, e));
			links(form, "verifiedBy", "Verified by", "The verification cases that check it.", verifiers(form, e));
		}
		if (e.metaclass.equals("RequirementDefinition")) {
			links(form, "usages", "Requirements", "The requirements this defines.", usages(form, e));
		} else if (e.metaclass.equals("VerificationCaseDefinition")) {
			links(form, "usages", "Verification cases", "The verification cases this defines.", usages(form, e));
		}
	}

	private static void inherited(Form form, Element e) {
		List<Object> entries = new ArrayList<>();
		for (Inherited.Item item : Inherited.of(form.workspace.resolver, e)) {
			entries.add(Inherited.json(form.workspace.resolver, item, !e.inUsedLibrary()));
		}
		if (!entries.isEmpty()) {
			form.add("general", "inherited", "inherited", entries)
					.text("From the definition", "What it gets from its definition, and the values it gives.")
					.disable(DERIVED);
		}
	}

	private static void links(Form form, String name, String label, String help, List<Object> links) {
		form.add("general", name, "links", links).text(label, help).disable(DERIVED);
	}

	/** {@code id} the usage that states the link, {@code target} where it leads. */
	private static Map<String, Object> link(Element usage, Element target) {
		String label = target.name != null ? target.name : Words.label(target, Words.kind(target));
		return new LinkedHashMap<>(Json.object("id", usage.id, "label", label, "targetId", target.id));
	}

	private static List<Object> satisfiers(Form form, Element requirement) {
		List<Object> out = new ArrayList<>();
		for (Element e : form.workspace.elements) {
			if (!e.metaclass.equals("SatisfyRequirementUsage") || e.isNegated
					|| !ModelEvaluator.satisfied(e).contains(requirement)) continue;
			Element by = satisfier(e);
			if (by != null) out.add(link(e, by));
		}
		return out;
	}

	/** The one named behind 'by', or else what holds the 'satisfy'. */
	private static Element satisfier(Element satisfy) {
		for (Element.End end : satisfy.ends) {
			if (end.role.equals("by") && end.ref != null && end.ref.target != null) return end.ref.target;
		}
		return satisfy.owner == null || satisfy.owner.isNamespaceOnly() ? null : satisfy.owner;
	}

	private static List<Object> verifiers(Form form, Element requirement) {
		Map<Element, Object> out = new LinkedHashMap<>();
		for (Element e : form.workspace.elements) {
			if (!"verify".equals(e.role) || e.references.isEmpty() || e.references.get(0).target != requirement) continue;
			Element holder = e.owner;
			while (holder != null && !Facts.isCase(holder)) holder = holder.owner;
			if (holder != null) out.putIfAbsent(holder, link(e, holder));
		}
		return new ArrayList<>(out.values());
	}

	private static List<Object> usages(Form form, Element definition) {
		Predicate<Element> typed = e -> !e.isDefinition() && e.types.stream().anyMatch(t -> t.target == definition);
		return new ArrayList<>(form.workspace.elements.stream().filter(typed).map(e -> (Object) link(e, e)).toList());
	}
}
