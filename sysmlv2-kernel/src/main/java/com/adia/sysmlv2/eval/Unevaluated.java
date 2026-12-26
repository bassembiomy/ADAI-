package com.adia.sysmlv2.eval;

import java.util.Collection;
import java.util.List;
import java.util.Set;
import java.util.stream.Stream;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Words;

/**
 * Looks for content of a case or requirement that could change the outcome and that no rule
 * evaluated. What is not known to be harmless counts.
 */
final class Unevaluated {
	/** Members that state traceability, order or documentation, never a condition. */
	private static final Set<String> HARMLESS = Set.of("Documentation", "Comment", "Membership", "ElementFilterMembership",
			"TextualRepresentation", "Multiplicity", "Namespace", "Dependency", "SatisfyRequirementUsage",
			"ConnectionUsage", "AllocationUsage", "SuccessionAsUsage", "AssertConstraintUsage");
	/** Features that hold values; they matter only where something reads them. */
	private static final Set<String> DATA = Set.of("AttributeUsage", "ReferenceUsage", "Feature", "EnumerationUsage",
			"PartUsage", "ItemUsage", "PortUsage", "OccurrenceUsage");
	/** Steps of a procedure. Without an assignment or a condition inside, they cannot change the outcome. */
	private static final Set<String> STEPS = Set.of("ActionUsage", "PerformActionUsage", "SendActionUsage", "AcceptActionUsage",
			"ForkNode", "JoinNode");
	private static final List<String> ROLES = List.of("subject", "actor", "stakeholder", "objective", "verify",
			"assume", "require", "frame", "return");

	private Unevaluated() {
	}

	/**
	 * Why the outcome cannot be confirmed, or null.
	 *
	 * @param evaluated the members the rules evaluated or read
	 */
	static String member(Collection<Element> containers, Set<Element> evaluated) {
		for (Element container : containers) {
			for (Element member : container.children) {
				if (evaluated.contains(member) || harmless(member)) continue;
				String name = member.name != null ? "'" + member.name + "' (" + Words.kind(member.metaclass) + ")"
						: Words.aKind(member.metaclass) + " without a name";
				return name + " is not evaluated, so the result cannot be confirmed";
			}
		}
		return null;
	}

	private static boolean harmless(Element member) {
		if (member.isDefinition() || member.isNamespaceOnly() || member.metaclass.startsWith("Metadata")
				|| HARMLESS.contains(member.metaclass) || member.role != null && ROLES.contains(member.role)) {
			return true;
		}
		return DATA.contains(member.metaclass) && !statesConditions(member, 0) || isPlainStep(member, 0);
	}

	private static boolean isPlainStep(Element step, int level) {
		return level <= 20 && STEPS.contains(step.metaclass) && refersToActionsOnly(step)
				&& step.children.stream().allMatch(c -> harmless(c) || isPlainStep(c, level + 1));
	}

	/** An action can also be typed by or taken from a case, which does decide something. */
	private static boolean refersToActionsOnly(Element step) {
		return Stream.of(step.types, step.specializes, step.redefines, step.references).flatMap(Collection::stream)
				.allMatch(r -> r.target != null
						&& (r.target.metaclass.equals("ActionDefinition") || isPlainStep(r.target, 15)));
	}

	private static boolean statesConditions(Element element, int level) {
		return level > 20 || element.children.stream().anyMatch(c -> !c.isDefinition()
				&& (c.metaclass.contains("Constraint") || c.metaclass.contains("Requirement")
						|| statesConditions(c, level + 1)));
	}
}
