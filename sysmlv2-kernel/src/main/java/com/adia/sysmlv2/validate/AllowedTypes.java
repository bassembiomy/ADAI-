package com.adia.sysmlv2.validate;

import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/** For each usage metaclass, the definitions of which at least one must type it. */
public final class AllowedTypes {
	private static final Map<String, Set<String>> ALLOWED = new HashMap<>();

	private static Set<String> set(String... names) {
		Set<String> result = new HashSet<>();
		for (String name : names) result.add(name);
		return result;
	}

	private static Set<String> union(Set<String> base, String... more) {
		Set<String> result = new HashSet<>(base);
		result.addAll(set(more));
		return result;
	}

	static {
		Set<String> views = set("ViewDefinition");
		Set<String> renderings = set("RenderingDefinition");
		Set<String> connections = set("ConnectionDefinition", "InterfaceDefinition", "AllocationDefinition",
				"FlowDefinition", "Association", "AssociationStructure", "Interaction");
		Set<String> parts = union(connections, "PartDefinition", "ViewDefinition", "RenderingDefinition");
		Set<String> items = union(parts, "ItemDefinition", "MetadataDefinition", "PortDefinition", "Structure");
		Set<String> verifications = set("VerificationCaseDefinition");
		Set<String> analyses = set("AnalysisCaseDefinition");
		Set<String> useCases = set("UseCaseDefinition");
		Set<String> cases = set("CaseDefinition", "AnalysisCaseDefinition", "VerificationCaseDefinition",
				"UseCaseDefinition");
		Set<String> calculations = union(cases, "CalculationDefinition", "Function");
		Set<String> states = set("StateDefinition", "Behavior");
		Set<String> actions = union(calculations, "ActionDefinition", "StateDefinition", "Behavior", "Interaction",
				"FlowDefinition");
		Set<String> concerns = set("ConcernDefinition");
		Set<String> requirements = set("RequirementDefinition", "ConcernDefinition", "ViewpointDefinition");
		Set<String> constraints = union(requirements, "ConstraintDefinition", "Predicate");
		ALLOWED.put("AttributeUsage", set("AttributeDefinition", "EnumerationDefinition", "DataType"));
		ALLOWED.put("EnumerationUsage", set("EnumerationDefinition"));
		ALLOWED.put("OccurrenceUsage", union(items, "OccurrenceDefinition", "Class"));
		ALLOWED.put("ItemUsage", union(items, "Class"));
		ALLOWED.put("PartUsage", parts);
		ALLOWED.put("PortUsage", set("PortDefinition"));
		ALLOWED.put("ConnectionUsage", connections);
		ALLOWED.put("InterfaceUsage", set("InterfaceDefinition"));
		ALLOWED.put("AllocationUsage", set("AllocationDefinition"));
		ALLOWED.put("FlowUsage", set("FlowDefinition", "Interaction", "ConnectionDefinition", "Association"));
		ALLOWED.put("ActionUsage", actions);
		ALLOWED.put("PerformActionUsage", actions);
		ALLOWED.put("StateUsage", states);
		ALLOWED.put("ExhibitStateUsage", states);
		ALLOWED.put("ConstraintUsage", constraints);
		ALLOWED.put("AssertConstraintUsage", constraints);
		ALLOWED.put("RequirementUsage", requirements);
		ALLOWED.put("SatisfyRequirementUsage", requirements);
		ALLOWED.put("ConcernUsage", concerns);
		ALLOWED.put("CalculationUsage", calculations);
		ALLOWED.put("CaseUsage", cases);
		ALLOWED.put("AnalysisCaseUsage", analyses);
		ALLOWED.put("VerificationCaseUsage", verifications);
		ALLOWED.put("UseCaseUsage", useCases);
		ALLOWED.put("IncludeUseCaseUsage", useCases);
		ALLOWED.put("ViewUsage", views);
		ALLOWED.put("ViewpointUsage", set("ViewpointDefinition"));
		ALLOWED.put("RenderingUsage", renderings);
		ALLOWED.put("MetadataUsage", set("MetadataDefinition", "Metaclass"));
	}

	private AllowedTypes() {
	}

	public static Set<String> of(String metaclass) {
		return ALLOWED.get(metaclass);
	}
}
