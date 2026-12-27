package com.adia.sysmlv2.validate;

import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;

/** Subjects, objectives and conditions of cases and requirements. */
final class CaseRules extends Rules {
	private final ModelFacts facts;
	private final Set<Element> verified = Collections.newSetFromMap(new IdentityHashMap<>());

	CaseRules(ModelFacts facts) {
		super(facts.workspace);
		this.facts = facts;
	}

	void run() {
		for (Element e : facts.elements) {
			if ("verify".equals(e.role)) e.references.forEach(r -> verified.add(r.target));
		}
		for (Element e : facts.elements) {
			if (isCase(e)) cases(e);
			else if (isRequirement(e)) requirement(e);
		}
	}

	private static boolean isCase(Element e) {
		boolean kind = switch (e.metaclass) {
			case "CaseDefinition", "CaseUsage", "AnalysisCaseDefinition", "AnalysisCaseUsage",
					"VerificationCaseDefinition", "VerificationCaseUsage", "UseCaseDefinition",
					"UseCaseUsage" -> true;
			default -> false;
		};
		return kind && e.role == null && !e.isAbstract && e.references.isEmpty() && e.redefines.isEmpty();
	}

	/** A declared requirement, as opposed to an objective, a reference to one or a redefinition. */
	static boolean isRequirement(Element e) {
		boolean kind = e.metaclass.equals("RequirementUsage") || e.metaclass.equals("RequirementDefinition");
		return kind && e.role == null && (e.declaredName != null || e.declaredShortName != null) && !e.isAbstract
				&& e.references.isEmpty() && e.redefines.isEmpty();
	}

	/** True if a type or general of the element cannot be known. */
	private static boolean unknownGeneral(Element e) {
		for (List<Ref> refs : List.of(e.types, e.specializes)) {
			for (Ref ref : refs) {
				if (ref.target == null || ref.target.isLibrary) return true;
			}
		}
		return false;
	}

	/** Cases and requirements nested in one of their kind take its subject. */
	private static boolean nested(Element e) {
		return e.owner != null && (e.owner.metaclass.contains("Case") || e.owner.metaclass.contains("Requirement"));
	}

	private void cases(Element e) {
		if (unknownGeneral(e)) return;
		List<Element> members = facts.allMembers(e);
		if (!nested(e) && members.stream().noneMatch(m -> "subject".equals(m.role))) {
			report("warning", "CASE_NO_SUBJECT", "the case " + label(e) + " has no subject", e, null);
		}
		if (e.metaclass.startsWith("VerificationCase") && !verifies(e)) {
			report("warning", "VERIFICATION_NO_REQUIREMENT",
					"the verification " + label(e) + " verifies no requirement", e, null);
		}
	}

	/** True if a verify member occurs in the case, its generals or what they own. */
	private boolean verifies(Element e) {
		for (Element type : facts.closure(e)) {
			if (hasVerify(type, 0)) return true;
		}
		return false;
	}

	private boolean hasVerify(Element e, int depth) {
		if (depth > 20) return true;
		for (Element child : e.children) {
			if ("verify".equals(child.role) || "objective".equals(child.role) && unknownGeneral(child)) return true;
			if (hasVerify(child, depth + 1)) return true;
			if ("objective".equals(child.role)) {
				for (Element general : facts.closure(child)) {
					if (general != child && hasVerify(general, depth + 1)) return true;
				}
			}
		}
		return false;
	}

	private void requirement(Element e) {
		if (unknownGeneral(e)) return;
		List<Element> members = facts.allMembers(e);
		boolean group = members.stream().anyMatch(m -> m.metaclass.equals("RequirementUsage")
				&& !"objective".equals(m.role) && !"require".equals(m.role) && !"assume".equals(m.role));
		if (!group && !nested(e) && members.stream().noneMatch(m -> "subject".equals(m.role))) {
			report("info", "REQUIREMENT_NO_SUBJECT", "the requirement " + label(e) + " has no subject", e, null);
		}
		boolean condition = members.stream().anyMatch(m -> "require".equals(m.role)
				|| m.metaclass.equals("ConstraintUsage") && !"assume".equals(m.role)
				|| m.metaclass.equals("AssertConstraintUsage"));
		if (!group && !condition && !verified.contains(e)) {
			report("info", "REQUIREMENT_NOT_TESTABLE",
					"the requirement " + label(e) + " has no condition that can be checked", e, null);
		}
	}
}
