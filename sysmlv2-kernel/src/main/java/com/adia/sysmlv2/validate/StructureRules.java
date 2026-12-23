package com.adia.sysmlv2.validate;

import java.util.HashSet;
import java.util.Map;
import java.util.HashMap;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.resolve.Workspace;

/** Names, multiplicities, connector ends, subject position and quantity units. */
final class StructureRules extends Rules {
	StructureRules(Workspace workspace) {
		super(workspace);
	}

	void run() {
		Map<String, Element> global = new HashMap<>();
		for (Element root : workspace.roots) duplicates(root, global);
		for (Element e : workspace.elements) {
			duplicates(e, new HashMap<>(2));
			multiplicity(e);
			connectorEnds(e);
			subjectOrder(e);
			singleSubject(e);
			returnPlacement(e);
			referentialOwners(e);
			units(e);
		}
	}

	private void duplicates(Element namespace, Map<String, Element> taken) {
		for (Element member : namespace.children) {
			Set<String> own = new HashSet<>(2);
			if (member.declaredName != null) own.add(member.declaredName);
			if (member.declaredShortName != null) own.add(member.declaredShortName);
			for (String name : own) {
				Element first = taken.putIfAbsent(name, member);
				if (first != null) {
					error("DUPLICATE_NAME", "'" + name + "' is already used in this namespace, first on line "
							+ first.file.position(first.start)[0]
							+ (first.file == member.file ? "" : " of " + first.file.path), member);
				}
			}
		}
	}

	private void multiplicity(Element e) {
		if (e.multiplicity == null) return;
		Long lower = bound(e.multiplicity.lower);
		Long upper = bound(e.multiplicity.upper);
		boolean invalid = lower != null && lower < 0 || upper != null && upper < 0
				|| lower != null && upper != null && lower > upper || nonInteger(e.multiplicity.lower)
				|| nonInteger(e.multiplicity.upper);
		if (invalid) error("MULTIPLICITY", "invalid multiplicity [" + e.multiplicity.text + "]", e);
	}

	private static Long bound(Expr x) {
		if (x == null) return null;
		if (x.kind == Expr.Kind.UNARY && "-".equals(x.op)) {
			Long inner = bound(x.args.get(0));
			return inner == null ? null : -inner;
		}
		return x.kind == Expr.Kind.LITERAL && x.value instanceof Long n ? n : null;
	}

	private static boolean nonInteger(Expr x) {
		return x != null && x.kind == Expr.Kind.LITERAL && x.value != null && !(x.value instanceof Long);
	}

	private void connectorEnds(Element e) {
		boolean connector = switch (e.metaclass) {
			case "ConnectionUsage", "InterfaceUsage", "AllocationUsage", "BindingConnectorAsUsage",
					"SuccessionAsUsage", "FlowUsage", "SuccessionFlowUsage", "Connector", "BindingConnector",
					"Succession", "Flow" -> true;
			default -> false;
		};
		if (e.metaclass.equals("ConnectionDefinition") || e.metaclass.equals("InterfaceDefinition")) {
			long ends = e.children.stream().filter(c -> c.isEnd).count();
			if (ends == 1 && !e.isAbstract && e.specializes.isEmpty()) {
				error("CONNECTOR_ENDS", "a connection needs at least two ends", e);
			}
		}
		if (!connector) return;
		long ends = e.ends.stream().filter(end -> end.role.equals("end")).count();
		if (ends == 1) error("CONNECTOR_ENDS", "a connector needs at least two ends", e);
		for (Element.End end : e.ends) {
			if (end.ref == null || end.ref.target == null) continue;
			Element target = end.ref.target;
			// Allocations are commonly drawn between definitions; everything else connects features.
			boolean allowed = target.isFeature() || e.metaclass.equals("AllocationUsage") && target.isDefinition();
			if (!allowed) error("CONNECTOR_ENDS", "'" + end.ref.text + "' is not a feature", e, end.ref);
		}
	}

	private void subjectOrder(Element e) {
		if (!e.metaclass.contains("Requirement") && !e.metaclass.contains("Case")
				&& !e.metaclass.contains("Concern") && !e.metaclass.contains("Viewpoint")) return;
		List<Element> members = e.children;
		boolean parameterSeen = false;
		for (Element member : members) {
			if ("subject".equals(member.role)) {
				if (parameterSeen) error("SUBJECT_ORDER", "the subject must be the first parameter", member);
			} else if (member.direction != null || "actor".equals(member.role) || "stakeholder".equals(member.role)) {
				parameterSeen = true;
			}
		}
	}

	private void singleSubject(Element e) {
		e.children.stream().filter(member -> "subject".equals(member.role)).skip(1)
				.forEach(member -> error("SUBJECT_COUNT", "only one subject is allowed", member));
	}

	/** Only calculations, cases, constraints and requirements have a return parameter. */
	private void returnPlacement(Element e) {
		if (!"return".equals(e.role) || e.owner == null) return;
		String owner = e.owner.metaclass;
		boolean computes = List.of("Calculation", "Case", "Constraint", "Function", "Predicate", "Expression",
				"Requirement", "Concern", "Viewpoint").stream().anyMatch(owner::contains);
		if (!computes) error("RETURN_PLACEMENT", "a return parameter needs a calculation or a case", e);
	}

	/** Attributes hold values and ports are interaction points: neither is made of parts or items. */
	private void referentialOwners(Element e) {
		boolean composite = (e.metaclass.equals("PartUsage") || e.metaclass.equals("ItemUsage")) && !e.isReference
				&& !e.isEnd && e.direction == null && e.role == null;
		if (!composite || e.owner == null) return;
		String owner = e.owner.metaclass;
		if (owner.startsWith("Attribute") || owner.startsWith("Port") || owner.startsWith("ConjugatedPort")) {
			error("COMPOSITE_FEATURE", label(e) + " must be a reference ('ref') within " + owner, e);
		}
	}

	private void units(Element e) {
		Elements.forEachExpression(e, x -> unit(x, e));
	}

	private void unit(Expr x, Element context) {
		if (x.kind == Expr.Kind.QUANTITY) {
			Expr unit = x.args.get(1);
			if (unit.kind == Expr.Kind.NAME && unit.ref.target != null && !unit.ref.target.isFeature()) {
				error("UNIT", "'" + unit.ref.text + "' is not a unit of measure", context, unit.ref);
			}
		}
		for (Expr arg : x.args) unit(arg, context);
	}
}
