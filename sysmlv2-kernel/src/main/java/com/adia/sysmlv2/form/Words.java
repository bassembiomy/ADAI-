package com.adia.sysmlv2.form;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.api.Kind;
import com.adia.sysmlv2.api.KindCatalogue;
import com.adia.sysmlv2.model.Element;

/** The catalogue kind that makes an element, its label and the sentence that says what it is. */
final class Words {
	private static final Map<String, String> THINGS = new HashMap<>();
	private static final Map<String, String> SENTENCES = new HashMap<>();

	static {
		thing("Attribute", "a value, such as a mass or a name");
		thing("Enumeration", "one of a fixed list of values");
		thing("Occurrence", "something that exists or happens over time");
		thing("Item", "something that flows, is stored or is worked on");
		thing("Part", "something the system is made of");
		thing("Port", "a point where something connects to the outside");
		thing("Connection", "a link between features");
		thing("Interface", "a link between ports");
		thing("Allocation", "an assignment of one thing to another, such as a function to a part");
		thing("Flow", "a transfer of something from one feature to another");
		thing("Action", "a step of behaviour");
		thing("State", "a situation something can be in");
		thing("Calculation", "a computation that returns a result");
		thing("Constraint", "a condition that is true or false");
		thing("Requirement", "a condition a design has to meet");
		thing("Concern", "a matter somebody cares about");
		thing("Case", "a study or procedure with a goal");
		thing("AnalysisCase", "an analysis that computes a result");
		thing("VerificationCase", "a procedure that checks requirements");
		thing("UseCase", "something a system does for somebody");
		thing("View", "a selection of the model to show");
		thing("Viewpoint", "what a view has to satisfy for somebody");
		thing("Rendering", "a way of drawing a view");
		thing("Metadata", "extra information about other elements");
		sentence("Package", "A folder that groups elements under one name.");
		sentence("LibraryPackage", "A package of definitions meant to be reused.");
		sentence("NamespaceImport", "Makes the members of another namespace visible here by their short names.");
		sentence("MembershipImport", "Makes one element of another namespace visible here by its short name.");
		sentence("NamespaceExpose", "Shows the members of a namespace in this view.");
		sentence("MembershipExpose", "Shows one element in this view.");
		sentence("Membership", "A second name for an element that is declared elsewhere.");
		sentence("Dependency", "Says that some elements rely on others.");
		sentence("ElementFilterMembership", "Lets through only the elements that meet the condition.");
		sentence("Comment", "A note about one or more elements.");
		sentence("Documentation", "The description of the element that owns it.");
		sentence("TextualRepresentation", "A representation of the owner in another language.");
		sentence("ReferenceUsage", "A feature that only refers to something that exists elsewhere.");
		sentence("BindingConnectorAsUsage", "Says that two features are always equal.");
		sentence("SuccessionAsUsage", "Says that one step comes after another.");
		sentence("SuccessionFlowUsage", "A transfer that happens after its source is done and before its target starts.");
		sentence("TransitionUsage", "A change from one state or step to another, when something happens.");
		sentence("PerformActionUsage", "An action that its owner carries out.");
		sentence("AcceptActionUsage", "A step that waits until something arrives or happens.");
		sentence("SendActionUsage", "A step that sends something to a receiver.");
		sentence("AssignmentActionUsage", "A step that gives a feature a new value.");
		sentence("IfActionUsage", "A step that does something only when a condition is true.");
		sentence("WhileLoopActionUsage", "A step that repeats while a condition is true.");
		sentence("ForLoopActionUsage", "A step that repeats once for every value of a sequence.");
		sentence("TerminateActionUsage", "A step that ends the life of something.");
		sentence("ForkNode", "Starts several steps at the same time.");
		sentence("JoinNode", "Waits for several steps to finish before going on.");
		sentence("DecisionNode", "Goes on along one of several branches.");
		sentence("MergeNode", "Brings several alternative branches together.");
		sentence("ExhibitStateUsage", "A state machine that its owner goes through.");
		sentence("AssertConstraintUsage", "A constraint that is stated to hold.");
		sentence("SatisfyRequirementUsage", "Says that something meets a requirement.");
		sentence("IncludeUseCaseUsage", "A use case that takes place as part of this one.");
		sentence("EventOccurrenceUsage", "A moment its owner takes part in.");
	}

	private static void thing(String stem, String phrase) {
		THINGS.put(stem, phrase);
	}

	private static void sentence(String metaclass, String sentence) {
		SENTENCES.put(metaclass, sentence);
	}

	private Words() {
	}

	static String summary(Element e) {
		String fixed = SENTENCES.get(e.metaclass);
		if (fixed != null) return fixed;
		boolean definition = e.metaclass.endsWith("Definition");
		String stem = e.metaclass.replaceAll("(Definition|Usage)$", "");
		String phrase = THINGS.get(stem);
		if (phrase == null) return "A " + com.adia.sysmlv2.model.Words.kind(e.metaclass) + " of the model.";
		return definition ? "Describes a kind of " + phrase.replaceFirst("^(a|an) ", "") + " that usages can share."
				: Character.toUpperCase(phrase.charAt(0)) + phrase.substring(1) + ".";
	}

	static String label(Element e, String kind) {
		List<Element> blocks = e.owner == null ? List.of() : Facts.blocks(e.owner);
		int block = blocks.indexOf(e);
		if (block >= 0) {
			if (!e.owner.metaclass.equals("IfActionUsage")) return "Repeat";
			return block == 0 ? "Then" : e.metaclass.equals("IfActionUsage") ? "Otherwise if" : "Otherwise";
		}
		if ("effect".equals(e.role)) return "Effect";
		if ("input".equals(kind)) return "Input";
		if ("output".equals(kind)) return "Output";
		return plain(KindCatalogue.kinds().stream().filter(k -> k.kind().equals(kind)).map(Kind::title).findFirst()
				.orElseGet(() -> title(e.metaclass)));
	}

	/** "Part Usage" is called a part; a definition keeps its word. */
	static String plain(String label) {
		return label.replaceFirst(" (As )?Usage$", "");
	}

	private static String title(String metaclass) {
		return metaclass.replaceAll("(?<=[a-z])(?=[A-Z])", " ");
	}

	static String kind(Element e) {
		if (e.role != null) {
			switch (e.role) {
				case "subject", "actor", "stakeholder", "objective", "frame", "verify", "render": return e.role;
				// 'return attribute r' is an attribute; only the bare 'return r' is a kind of its own.
				case "return":
					if (e.metaclass.equals("ReferenceUsage")) return e.role;
					break;
				case "assume": return "assume-constraint";
				case "require": return e.metaclass.equals("ConstraintUsage") ? "require-constraint" : "requirement";
				case "entry", "do", "exit": return e.role + "-action";
				case "filter": return "filter";
				case "payload", "crossing", "initial": return null;
				default:
			}
		}
		if (Facts.isKeyword(e)) return "metadata";
		return switch (e.metaclass) {
			case "LibraryPackage" -> "library-package";
			case "Package" -> "package";
			case "NamespaceImport" -> "import";
			case "MembershipImport" -> "membership-import";
			case "NamespaceExpose" -> "expose";
			case "MembershipExpose" -> "membership-expose";
			case "Membership" -> "alias";
			case "FlowUsage" -> e.isMessage ? "message" : "flow";
			case "ReferenceUsage" -> "variant".equals(e.role) && !e.references.isEmpty() ? "variant-ref"
					: "in".equals(e.direction) ? "input" : "out".equals(e.direction) ? "output" : "reference";
			case "TransitionUsage" -> e.mark("keyword") == null && e.mark("else") != null ? "else-branch" : "transition";
			default -> KindCatalogue.kinds().stream()
					.filter(k -> k.metaclass().equals(e.metaclass) && !k.kind().startsWith("ref-"))
					.map(Kind::kind).filter(k -> !List.of("entry-action", "do-action", "exit-action", "objective", "verify")
							.contains(k))
					.findFirst().orElse(null);
		};
	}
}
