package com.adia.sysmlv2.validate;

import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;

/** The empty cells and missing traces of a MagicGrid model. Asked for only, and only information. */
final class MethodRules extends Rules {
	private static final Pattern NEEDS = Pattern.compile("need|stakeholder", Pattern.CASE_INSENSITIVE);
	private static final Pattern MEASURE = Pattern.compile("(?i).*(measure|moe|mop).*");

	private final ModelFacts facts;

	MethodRules(ModelFacts facts) {
		super(facts.workspace);
		this.facts = facts;
	}

	void run() {
		// What is missing in the model as a whole is said at its own first element, not in a used library.
		Element model = facts.elements.stream().filter(e -> !e.inUsedLibrary()).findFirst().orElse(null);
		if (model == null) return;
		boolean useCase = false;
		boolean context = false;
		boolean measure = false;
		for (Element e : facts.elements) {
			useCase |= e.metaclass.startsWith("UseCase");
			context |= e.metaclass.startsWith("Part")
					&& e.children.stream().filter(c -> c.metaclass.equals("PartUsage")).count() > 1;
			measure |= e.metaclass.startsWith("AnalysisCase") || e.metaclass.startsWith("Metadata")
					&& e.types.stream().anyMatch(t -> MEASURE.matcher(t.simpleName()).matches());
		}
		if (!useCase) missing("METHOD_NO_USE_CASE", "the model has no use case", model);
		if (!context) missing("METHOD_NO_CONTEXT", "the model has no system context with its users and parts", model);
		if (!measure) missing("METHOD_NO_MEASURE", "the model has no measure of effectiveness", model);
		functions();
		requirements();
		actors();
	}

	private void missing(String code, String message, Element e) {
		report("info", code, message, e, null);
	}

	/** Functions that no part performs and nothing allocates or uses. */
	private void functions() {
		Set<Element> used = Collections.newSetFromMap(new IdentityHashMap<>());
		for (ModelFacts.Use use : facts.uses()) {
			for (Ref.Segment segment : use.ref().segments) {
				if (segment.target != null && !within(use.writer(), segment.target)) used.add(segment.target);
			}
		}
		for (Element e : facts.elements) {
			boolean function = e.metaclass.equals("ActionDefinition")
					|| e.metaclass.equals("ActionUsage") && e.owner.isNamespaceOnly();
			if (function && e.name != null && !e.isAbstract && !used.contains(e)) {
				missing("METHOD_FUNCTION_NOT_ALLOCATED", "the function '" + e.name + "' is not allocated to a part", e);
			}
		}
	}

	private static boolean within(Element e, Element ancestor) {
		for (Element up = e; up != null; up = up.owner) {
			if (up == ancestor) return true;
		}
		return false;
	}

	/** Requirements with no link to another requirement and no place among the needs. */
	private void requirements() {
		Set<Element> linked = Collections.newSetFromMap(new IdentityHashMap<>());
		for (Element e : facts.elements) {
			if (!e.metaclass.equals("Dependency") && !e.metaclass.equals("ConnectionUsage")
					&& !e.metaclass.equals("AllocationUsage")) continue;
			List<Element> ends = e.ends.stream().map(ModelFacts::element)
					.filter(x -> x != null && x.metaclass.startsWith("Requirement")).toList();
			if (ends.size() > 1) linked.addAll(ends);
		}
		for (Element e : facts.elements) {
			if (!e.metaclass.equals("RequirementUsage") || !CaseRules.isRequirement(e) || linked.contains(e)
					|| !e.specializes.isEmpty() || !e.types.isEmpty() || need(e)
					|| e.children.stream().anyMatch(c -> c.metaclass.equals("RequirementUsage"))) continue;
			missing("METHOD_REQUIREMENT_NOT_DERIVED",
					"the requirement " + label(e) + " is not traced to a stakeholder need", e);
		}
	}

	private static boolean need(Element e) {
		for (Element up = e.owner; up != null; up = up.owner) {
			if (up.metaclass.startsWith("Requirement") || up.name != null && NEEDS.matcher(up.name).find()) return true;
		}
		return false;
	}

	private void actors() {
		for (Element e : facts.elements) {
			if (!e.metaclass.equals("UseCaseDefinition") && !e.metaclass.equals("UseCaseUsage")) continue;
			if (e.role != null || e.isAbstract || !e.references.isEmpty() || !e.redefines.isEmpty()) continue;
			if (facts.allMembers(e).stream().noneMatch(m -> "actor".equals(m.role))) {
				missing("METHOD_USE_CASE_NO_ACTOR", "the use case " + label(e) + " has no actor", e);
			}
		}
	}
}
