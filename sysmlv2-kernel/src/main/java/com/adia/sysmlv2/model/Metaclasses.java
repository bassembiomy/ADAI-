package com.adia.sysmlv2.model;

import java.util.Set;

/** Classification of OMG metaclass names. */
public final class Metaclasses {
	private static final Set<String> KERML_TYPES = Set.of("Type", "Classifier", "Class", "Structure", "DataType",
			"Association", "AssociationStructure", "Behavior", "Function", "Predicate", "Interaction", "Metaclass");
	private static final Set<String> FEATURES = Set.of("Feature", "Step", "Expression", "BooleanExpression",
			"Invariant", "Connector", "BindingConnector", "Succession", "Flow", "SuccessionFlow", "MetadataFeature",
			"ForkNode", "JoinNode", "DecisionNode", "MergeNode", "Multiplicity", "MultiplicityRange",
			"BindingConnectorAsUsage", "SuccessionAsUsage", "ReferenceUsage");

	private Metaclasses() {
	}

	public static boolean isKermlType(String metaclass) {
		return KERML_TYPES.contains(metaclass);
	}

	public static boolean isFeature(String metaclass) {
		return metaclass.endsWith("Usage") || FEATURES.contains(metaclass);
	}
}
