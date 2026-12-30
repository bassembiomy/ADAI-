package com.adia.sysmlv2.form;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;

import com.adia.sysmlv2.api.Kind;
import com.adia.sysmlv2.api.KindCatalogue;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.resolve.Workspace;

/** What an element can own, with the reason where something is missing first. */
final class Offers {
	private static final String NOTES = "comment doc rep metadata ";
	private static final String NAMES = NOTES + "import membership-import alias dependency ";
	private static final String DEFINITIONS = "attribute-def enum-def occurrence-def item-def part-def port-def "
			+ "connection-def interface-def allocation-def flow-def action-def state-def calc-def constraint-def "
			+ "requirement-def concern-def use-case-def verification-def metadata-def ";
	private static final String PARTS = "attribute item part ref-part ref-item reference ";
	private static final String CONDITIONS = "calc constraint assert-constraint ";
	private static final String STEPS = "action perform fork join decide merge accept send assign if while for "
			+ "terminate else-branch succession flow succession-flow message binding input output ";
	private static final String STRUCTURE = PARTS + "occurrence event-occurrence port connection interface "
			+ "allocation binding flow succession-flow message succession action perform state exhibit-state "
			+ CONDITIONS + "requirement satisfy use-case analysis verification variant-ref " + DEFINITIONS + NAMES;
	private static final String STATE = "state transition entry-action do-action exit-action exhibit-state port "
			+ PARTS + "action perform binding variant-ref state-def attribute-def " + CONDITIONS + NAMES;
	private static final String STATEMENT = "subject actor stakeholder assume-constraint require-constraint "
			+ "requirement concern frame attribute reference part calc constraint variant-ref " + NAMES;
	private static final String CASE = "subject actor objective include-use-case return verify requirement " + PARTS
			+ CONDITIONS + STEPS + "variant-ref " + NAMES;
	private static final String KERML_OWN = "package library-package import membership-import alias comment doc rep "
			+ "dependency ";

	private Offers() {
	}

	/** {@code owner} is null for the top level. */
	static List<Object> of(Workspace workspace, Element owner) {
		boolean kerml = owner != null ? owner.file.isKerml() : workspace.roots.stream()
				.filter(r -> !r.file.isUsedLibrary()).findFirst().map(r -> r.file.isKerml()).orElse(false);
		List<String> wanted = List.of(family(owner, kerml).trim().split(" +"));
		List<Object> out = new ArrayList<>();
		for (Kind kind : KindCatalogue.kinds()) {
			boolean ofKerml = kind.language().equals("kerml");
			if (!(ofKerml ? kerml && wanted.contains("kerml") : wanted.contains(kind.kind()))) continue;
			if (!kind.ownerKinds().isEmpty()
					&& (owner == null || !kind.ownerKinds().contains(owner.metaclass))) continue;
			out.add(Json.object("kind", kind.kind(), "reason", missing(workspace, owner, kind.kind())));
		}
		return out;
	}

	/** The kinds that make sense inside an owner of this sort. */
	private static String family(Element owner, boolean kerml) {
		if (owner == null || Facts.isPackage(owner)) {
			String top = kerml ? KERML_OWN + "kerml" : "package library-package filter " + STRUCTURE.replace("variant-ref ", "")
					+ "concern case view viewpoint rendering expose metadata-def view-def viewpoint-def "
					+ "rendering-def case-def analysis-def assign";
			return owner == null ? top.replace("doc ", "") : top;
		}
		String type = owner.metaclass;
		// One written as part of another line, as the succession in 'then b', has no place for members.
		if (type.equals("SuccessionAsUsage") && owner.bodyStart < 0 && owner.file.text.charAt(owner.end - 1) != ';') return "";
		if (Facts.isNote(owner) || owner.isImport() || Facts.isAlias(owner) || Facts.isInitial(owner)
				|| Facts.isFilter(owner) || Facts.isKeyword(owner)) return "";
		if (kerml) return "comment doc rep kerml";
		if (Facts.isNode(owner) || Facts.isTransition(owner) || Facts.isMetadata(owner) && !type.endsWith("Definition")
				|| type.equals("Dependency")) return NOTES;
		if (type.startsWith("Enumeration") && owner.isDefinition()) return "enum " + NOTES;
		if (type.startsWith("Attribute") || type.startsWith("Enumeration") || type.startsWith("Metadata")) {
			return "attribute reference variant-ref attribute-def " + CONDITIONS + NOTES;
		}
		if (type.startsWith("Port")) return "attribute ref-item reference port input output variant-ref " + CONDITIONS + NOTES;
		if (Facts.isStateBody(owner)) return STATE;
		if (Facts.isCase(owner)) return CASE;
		if (Facts.isRequirement(owner)) return STATEMENT + ("objective".equals(owner.role) ? "verify " : "");
		if (type.startsWith("Calculation") || type.contains("Constraint")) {
			return "input output return " + PARTS + CONDITIONS + "variant-ref " + NAMES;
		}
		if (type.startsWith("View")) return "view expose membership-expose render filter satisfy attribute reference " + NAMES;
		if (type.startsWith("Rendering")) return "view rendering part attribute reference variant-ref " + NAMES;
		if (Facts.isAction(owner) || type.endsWith("ActionUsage")) {
			boolean body = !type.equals("AcceptActionUsage") && !type.equals("SendActionUsage")
					&& !type.equals("AssignmentActionUsage") && !type.equals("TerminateActionUsage");
			return body ? STEPS + PARTS + "occurrence event-occurrence port state exhibit-state variant-ref "
					+ "action-def attribute-def item-def " + CONDITIONS + NAMES : "attribute reference " + NOTES;
		}
		if (Facts.isConnector(owner) || type.equals("SuccessionFlowUsage")) return "attribute reference part port variant-ref " + NOTES;
		return STRUCTURE;
	}

	/* ---- what is missing first ---- */

	private static String missing(Workspace workspace, Element owner, String kind) {
		if (owner == null || Facts.isPackage(owner)) {
			return kind.equals("satisfy") ? noRequirement(workspace, owner, "satisfy") : null;
		}
		switch (kind) {
			case "transition":
				return count(workspace, owner, e -> e.metaclass.endsWith("StateUsage")) >= 2 ? null
						: "A transition needs two states to go between. Add two states first.";
			case "succession":
				return count(workspace, owner, e -> e.metaclass.endsWith("ActionUsage") || Facts.isNode(e)
						|| e.metaclass.endsWith("StateUsage") || e.metaclass.endsWith("OccurrenceUsage")) > 0 ? null
								: "A succession needs a step to lead to. Add an action or another step first.";
			case "else-branch":
				return has(owner, c -> c.metaclass.equals("DecisionNode")) ? null
						: "There is no decision to branch from. Add a decision first.";
			case "variant-ref":
				if (!owner.isVariation) return "Only a variation has variants. Turn on Variation for this element first.";
				return !scope(workspace, owner).visible(owner, Element::isFeature).isEmpty() ? null
						: "There is no existing element to take as a variant. Add one first.";
			case "entry-action", "do-action", "exit-action": {
				String role = kind.replace("-action", "");
				return !has(owner, c -> role.equals(c.role)) ? null
						: "It already has something to do on " + role + ", and a state has only one.";
			}
			case "subject", "objective", "return", "render":
				return !has(owner, c -> kind.equals(c.role)) ? null
						: "It already has one " + kind + ", and there is only room for one.";
			case "satisfy", "verify":
				return noRequirement(workspace, owner, kind);
			case "assign":
				return !scope(workspace, owner).visible(owner, e -> e.isFeature() && !Facts.isAction(e)).isEmpty() ? null
						: "There is nothing to change yet. Add an attribute first.";
			case "binding":
				return !scope(workspace, owner).visible(owner, e -> e.isFeature() && !Facts.isAction(e)).isEmpty() ? null
						: "A binding joins two features. Add two features first.";
			default:
				return null;
		}
	}

	private static String noRequirement(Workspace workspace, Element owner, String kind) {
		boolean found = workspace.elements.stream()
				.anyMatch(e -> e.metaclass.equals("RequirementUsage") && e.name != null);
		return found ? null : "There is no requirement to " + kind + " yet. Add a requirement first.";
	}

	private static ChoicesScope scope(Workspace workspace, Element owner) {
		return new ChoicesScope(workspace, owner, false);
	}

	private static int count(Workspace workspace, Element owner, Predicate<Element> wanted) {
		return (int) scope(workspace, owner).members(owner).values().stream().filter(wanted).count();
	}

	private static boolean has(Element owner, Predicate<Element> wanted) {
		return owner.children.stream().anyMatch(wanted);
	}
}
