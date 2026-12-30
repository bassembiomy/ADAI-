package com.adia.sysmlv2.form;

import java.util.List;

import com.adia.sysmlv2.model.Element;

/** What an element is, as far as the form and its owner care. */
final class Facts {
	private Facts() {
	}

	static boolean isImport(Element e) {
		return e.isImport();
	}

	static boolean isAlias(Element e) {
		return e.metaclass.equals("Membership") && !"initial".equals(e.role);
	}

	static boolean isInitial(Element e) {
		return e.metaclass.equals("Membership") && "initial".equals(e.role);
	}

	static boolean isFilter(Element e) {
		return e.metaclass.equals("ElementFilterMembership");
	}

	static boolean isNote(Element e) {
		return e.metaclass.equals("Comment") || e.metaclass.equals("Documentation")
				|| e.metaclass.equals("TextualRepresentation");
	}

	static boolean isPackage(Element e) {
		return e.metaclass.equals("Package") || e.metaclass.equals("LibraryPackage");
	}

	static boolean isMetadata(Element e) {
		return e.metaclass.equals("MetadataUsage") || e.metaclass.equals("MetadataFeature");
	}

	/** A '#Keyword' written before another element, which holds no 'metadata' of its own. */
	static boolean isKeyword(Element e) {
		return isMetadata(e) && e.mark("keywords") != null && e.mark("keyword") == null;
	}

	static boolean isNode(Element e) {
		return e.metaclass.endsWith("Node");
	}

	static boolean isTransition(Element e) {
		return e.metaclass.equals("TransitionUsage");
	}

	static boolean isSuccession(Element e) {
		return e.metaclass.equals("SuccessionAsUsage") || e.metaclass.equals("Succession");
	}

	static boolean isBinding(Element e) {
		return e.metaclass.equals("BindingConnectorAsUsage") || e.metaclass.equals("BindingConnector");
	}

	static boolean isFlow(Element e) {
		return e.metaclass.equals("FlowUsage") || e.metaclass.equals("SuccessionFlowUsage") || e.metaclass.equals("Flow")
				|| e.metaclass.equals("SuccessionFlow");
	}

	/** Has ends written as such. */
	static boolean isConnector(Element e) {
		return isTransition(e) || isSuccession(e) || isBinding(e) || isFlow(e) || switch (e.metaclass) {
			case "ConnectionUsage", "InterfaceUsage", "AllocationUsage", "Connector" -> true;
			default -> false;
		};
	}

	/** 'then action x;': the target is declared in place and nothing but 'then' is written of the succession. */
	static boolean declaresTarget(Element e) {
		return e.ends.stream().anyMatch(end -> end.role.equals("target") && end.start < 0);
	}

	/** May have members that are its ends. */
	static boolean takesEnds(Element e) {
		return e != null && (e.metaclass.startsWith("Connection") || e.metaclass.startsWith("Interface")
				|| e.metaclass.startsWith("Allocation") || e.metaclass.startsWith("Flow")
				|| e.metaclass.startsWith("Association") || e.metaclass.equals("Connector"));
	}

	static boolean isStateBody(Element e) {
		return e.metaclass.equals("StateDefinition") || e.metaclass.equals("StateUsage")
				|| e.metaclass.equals("ExhibitStateUsage");
	}

	static boolean isAction(Element e) {
		return e.metaclass.equals("ActionDefinition") || e.metaclass.equals("ActionUsage")
				|| e.metaclass.equals("PerformActionUsage");
	}

	static boolean isRequirement(Element e) {
		return e.metaclass.startsWith("Requirement") || e.metaclass.startsWith("Concern")
				|| e.metaclass.startsWith("Viewpoint") || e.metaclass.equals("SatisfyRequirementUsage");
	}

	static boolean isCase(Element e) {
		return e.metaclass.contains("Case");
	}

	/** Calculations and constraints end in an expression. */
	static boolean isCalculation(Element e) {
		return e.metaclass.startsWith("Calculation") || e.metaclass.startsWith("Constraint")
				|| e.metaclass.equals("AssertConstraintUsage") || isCase(e);
	}

	/** Computes a result, so it may return one. */
	static boolean computes(Element e) {
		return e != null && (isCalculation(e) || isRequirement(e));
	}

	static boolean isView(Element e) {
		return e.metaclass.equals("ViewDefinition") || e.metaclass.equals("ViewUsage");
	}

	/** Kinds whose instances happen or take up space, which can be individuals and have portions. */
	static boolean isOccurrence(Element e) {
		return !e.metaclass.startsWith("Attribute") && !e.metaclass.startsWith("Enumeration")
				&& (e.metaclass.endsWith("Usage") || e.metaclass.endsWith("Definition")) && !isMetadata(e)
				&& !e.metaclass.startsWith("Metadata") && !e.metaclass.equals("ReferenceUsage");
	}

	/** The written blocks of an if or a loop, in order. */
	static List<Element> blocks(Element owner) {
		if (!owner.metaclass.equals("IfActionUsage") && !owner.metaclass.equals("WhileLoopActionUsage")
				&& !owner.metaclass.equals("ForLoopActionUsage")) return List.of();
		return owner.children.stream()
				.filter(c -> c.metaclass.equals("ActionUsage") || c.metaclass.equals("IfActionUsage")).toList();
	}

	static Element loopVariable(Element loop) {
		if (!loop.metaclass.equals("ForLoopActionUsage")) return null;
		return loop.children.stream().filter(c -> c.metaclass.equals("ReferenceUsage")).findFirst().orElse(null);
	}

	/** The metadata of a library type that states one of an element's own fields. */
	static Element statement(Element owner, String type) {
		return owner.children.stream().filter(c -> isMetadata(c) && !isKeyword(c) && !c.types.isEmpty()
				&& c.types.get(0).simpleName().equals(type) && c.about.isEmpty()).findFirst().orElse(null);
	}

	static boolean hasRisk(Element e) {
		return isRequirement(e) && !e.metaclass.equals("SatisfyRequirementUsage") || isCase(e);
	}

	/** The succession written after 'entry;', which says where a machine starts. */
	static Element start(Element state) {
		if (!isStateBody(state)) return null;
		for (Element child : state.children) {
			if (!child.metaclass.equals("SuccessionAsUsage")) continue;
			for (Element.End end : child.ends) {
				if (end.role.equals("source") && end.element != null && "entry".equals(end.element.role)) return child;
			}
		}
		return null;
	}

	/** The action or state written as 'entry', 'do' or 'exit'. */
	static Element subaction(Element state, String role) {
		return state.children.stream().filter(c -> role.equals(c.role)).findFirst().orElse(null);
	}
}
