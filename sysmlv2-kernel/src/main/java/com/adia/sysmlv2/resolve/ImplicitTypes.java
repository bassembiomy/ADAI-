package com.adia.sysmlv2.resolve;

import java.util.HashMap;
import java.util.Map;

import com.adia.sysmlv2.model.Element;

/** The library element each metaclass implicitly specializes (KerML and SysML semantic constraints). */
final class ImplicitTypes {
	private static final Map<String, String> BASE = new HashMap<>();

	private static void put(String metaclass, String qualifiedName) {
		BASE.put(metaclass, qualifiedName);
	}

	private static void pair(String stem, String definition, String usage) {
		put(stem + "Definition", definition);
		put(stem + "Usage", usage);
	}

	static {
		pair("Attribute", "Base::DataValue", "Base::dataValues");
		pair("Enumeration", "Base::DataValue", "Base::dataValues");
		pair("Occurrence", "Occurrences::Occurrence", "Occurrences::occurrences");
		pair("Item", "Items::Item", "Items::items");
		pair("Part", "Parts::Part", "Parts::parts");
		pair("Port", "Ports::Port", "Ports::ports");
		pair("Connection", "Connections::Connection", "Connections::connections");
		pair("Interface", "Interfaces::Interface", "Interfaces::interfaces");
		pair("Allocation", "Allocations::Allocation", "Allocations::allocations");
		pair("Flow", "Flows::Message", "Flows::messages");
		pair("Action", "Actions::Action", "Actions::actions");
		pair("State", "States::StateAction", "States::stateActions");
		pair("Calculation", "Calculations::Calculation", "Calculations::calculations");
		pair("Constraint", "Constraints::ConstraintCheck", "Constraints::constraintChecks");
		pair("Requirement", "Requirements::RequirementCheck", "Requirements::requirementChecks");
		pair("Concern", "Requirements::ConcernCheck", "Requirements::concernChecks");
		pair("Case", "Cases::Case", "Cases::cases");
		pair("AnalysisCase", "AnalysisCases::AnalysisCase", "AnalysisCases::analysisCases");
		pair("VerificationCase", "VerificationCases::VerificationCase", "VerificationCases::verificationCases");
		pair("UseCase", "UseCases::UseCase", "UseCases::useCases");
		pair("View", "Views::View", "Views::views");
		pair("Viewpoint", "Views::ViewpointCheck", "Views::viewpointChecks");
		pair("Rendering", "Views::Rendering", "Views::renderings");
		pair("Metadata", "Metadata::MetadataItem", "Metadata::metadataItems");
		put("ReferenceUsage", "Base::things");
		put("BindingConnectorAsUsage", "Links::selfLinks");
		put("SuccessionAsUsage", "Occurrences::happensBeforeLinks");
		put("SuccessionFlowUsage", "Flows::successionFlows");
		put("FlowUsage", "Flows::flows");
		put("PerformActionUsage", "Actions::actions");
		put("AcceptActionUsage", "Actions::acceptActions");
		put("SendActionUsage", "Actions::sendActions");
		put("AssignmentActionUsage", "Actions::assignmentActions");
		put("IfActionUsage", "Actions::ifThenActions");
		put("WhileLoopActionUsage", "Actions::whileLoopActions");
		put("ForLoopActionUsage", "Actions::forLoopActions");
		put("TerminateActionUsage", "Actions::terminateActions");
		put("ForkNode", "Actions::Action::forks");
		put("JoinNode", "Actions::Action::joins");
		put("DecisionNode", "Actions::Action::decisions");
		put("MergeNode", "Actions::Action::merges");
		put("ExhibitStateUsage", "States::stateActions");
		put("TransitionUsage", "Actions::transitionActions");
		put("AssertConstraintUsage", "Constraints::assertedConstraintChecks");
		put("SatisfyRequirementUsage", "Requirements::satisfiedRequirementChecks");
		put("IncludeUseCaseUsage", "UseCases::useCases");
		put("EventOccurrenceUsage", "Occurrences::occurrences");

		put("Type", "Base::Anything");
		put("Classifier", "Base::Anything");
		put("Class", "Occurrences::Occurrence");
		put("Structure", "Objects::Object");
		put("DataType", "Base::DataValue");
		put("Association", "Links::Link");
		put("AssociationStructure", "Objects::LinkObject");
		put("Behavior", "Performances::Performance");
		put("Function", "Performances::Evaluation");
		put("Predicate", "Performances::BooleanEvaluation");
		put("Interaction", "Transfers::Transfer");
		put("Metaclass", "Metaobjects::Metaobject");
		put("Feature", "Base::things");
		put("PayloadFeature", "Base::things");
		put("Step", "Performances::performances");
		put("Expression", "Performances::evaluations");
		put("BooleanExpression", "Performances::booleanEvaluations");
		put("Invariant", "Performances::trueEvaluations");
		put("Connector", "Links::links");
		put("BindingConnector", "Links::selfLinks");
		put("Succession", "Occurrences::happensBeforeLinks");
		put("SuccessionFlow", "Transfers::flowTransfersBefore");
		put("Flow", "Transfers::flowTransfers");
		put("MetadataFeature", "Metaobjects::metaobjects");
		put("Multiplicity", "Base::naturals");
		put("MultiplicityRange", "Base::naturals");
	}

	private ImplicitTypes() {
	}

	/** Qualified name of the implicit general type of an element, or null. */
	static String of(Element e) {
		if (e.ends.size() == 2 || endFeatures(e) == 2) {
			switch (e.metaclass) {
				case "ConnectionDefinition": return "Connections::BinaryConnection";
				case "ConnectionUsage": return "Connections::binaryConnections";
				case "InterfaceDefinition": return "Interfaces::BinaryInterface";
				case "InterfaceUsage": return "Interfaces::binaryInterfaces";
				case "Association": return "Links::BinaryLink";
				case "AssociationStructure": return "Objects::BinaryLinkObject";
				case "Connector": return "Links::binaryLinks";
				default:
			}
		}
		return BASE.get(e.metaclass);
	}

	static int endFeatures(Element e) {
		int count = 0;
		for (Element child : e.children) {
			if (child.isEnd) count++;
		}
		return count;
	}
}
