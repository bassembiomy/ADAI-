package com.adia.sysmlv2.api;

import java.util.HashMap;
import java.util.Map;

/** What each kind is called where it is offered, and one plain sentence saying what it is. */
final class KindWords {
	private static final Map<String, String> TITLES = new HashMap<>();
	private static final Map<String, String> SENTENCES = new HashMap<>();

	static {
		named("alias", "Alias");
		named("import", "Import (all members)");
		named("membership-import", "Import (one element)");
		named("expose", "Show (all members)");
		named("membership-expose", "Show (one element)");
		named("filter", "Filter");
		named("variant-ref", "Existing variant");
		named("else-branch", "Otherwise branch");
		named("input", "Input");
		named("output", "Output");

		say("package", "A folder that groups elements under one name.");
		say("library-package", "A package of definitions meant to be reused.");
		say("import", "Makes all members of another package usable here by their short names.");
		say("membership-import", "Makes one element of another package usable here by its short name.");
		say("alias", "A second name for an element that is declared elsewhere.");
		say("comment", "A note about one or more elements.");
		say("doc", "The description of the element that owns it.");
		say("rep", "The same thing written in another language.");
		say("dependency", "Says that one element relies on another.");
		say("filter", "Lets through only the elements that carry the chosen information.");

		both("attribute", "value, such as a mass or a name");
		say("enum-def", "A fixed list of values to choose from.");
		say("enum", "One value of the list.");
		both("occurrence", "thing that exists or happens over time");
		say("event-occurrence", "A moment that its owner takes part in.");
		both("item", "thing that flows, is stored or is worked on");
		both("part", "piece the system is made of");
		both("port", "point where something connects to the outside");
		say("ref-part", "A part that belongs elsewhere and is only referred to.");
		say("ref-item", "An item that belongs elsewhere and is only referred to.");
		say("reference", "A feature that only refers to something that exists elsewhere.");
		both("connection", "link between two or more features");
		both("interface", "link between ports");
		both("allocation", "assignment of one thing to another, such as a function to a part");
		both("flow", "transfer of something from one feature to another");
		say("message", "Something one side sends to another.");
		say("succession-flow", "A transfer that happens after its source is done and before its target starts.");
		say("binding", "Says that two features are always equal.");
		say("succession", "Says that one step comes after another.");

		both("action", "step of behaviour");
		both("calc", "computation that returns a result");
		both("constraint", "condition that is true or false");
		say("assert-constraint", "A condition that is stated to hold.");
		say("perform", "An action that its owner carries out.");
		say("fork", "Starts several steps at the same time.");
		say("join", "Waits for several steps to finish before going on.");
		say("decide", "Goes on along one of several branches.");
		say("merge", "Brings several alternative branches together.");
		say("accept", "A step that waits until something arrives or happens.");
		say("send", "A step that sends something to a receiver.");
		say("assign", "A step that gives a feature a new value.");
		say("if", "A step that does something only when a condition is true.");
		say("while", "A step that repeats while a condition is true.");
		say("for", "A step that repeats once for every value of a list.");
		say("terminate", "A step that ends the life of something.");
		say("else-branch", "The branch of a decision taken when no other one is.");
		say("input", "Something that comes into its owner.");
		say("output", "Something that goes out of its owner.");

		both("state", "situation something can be in");
		say("exhibit-state", "A state machine that its owner goes through.");
		say("transition", "A change from one state to another, when something happens.");
		say("entry-action", "What is done when the state is entered.");
		say("do-action", "What is done as long as the state lasts.");
		say("exit-action", "What is done when the state is left.");

		both("case", "study or procedure with a goal");
		both("use-case", "thing a system does for somebody");
		say("include-use-case", "A use case that takes place as part of this one.");
		say("subject", "Who or what it is about.");
		say("actor", "Who or what takes part from outside.");
		say("objective", "What the case is meant to find out.");
		say("return", "The result it computes.");
		both("analysis", "analysis that computes a result");
		both("verification", "procedure that checks requirements");
		say("verify", "A requirement that this checks.");
		both("requirement", "condition a design has to meet");
		both("concern", "matter somebody cares about");
		say("satisfy", "Says that something meets a requirement.");
		say("stakeholder", "Who has an interest in it.");
		say("assume-constraint", "A condition that is taken for granted.");
		say("require-constraint", "A condition that has to be met.");
		say("frame", "A concern that this addresses.");
		both("view", "selection of the model to show");
		both("viewpoint", "statement of what a view has to satisfy");
		both("rendering", "way of drawing a view");
		say("render", "How this view is drawn.");
		say("expose", "Shows all members of a package in this view.");
		say("membership-expose", "Shows one element in this view.");
		say("variant-ref", "Takes an existing element as one of the choices of this variation.");
		both("metadata", "kind of extra information about other elements");
		say("metadata", "Extra information about an element.");
	}

	private KindWords() {
	}

	private static void named(String kind, String title) {
		TITLES.put(kind, title);
	}

	private static void say(String kind, String sentence) {
		SENTENCES.put(kind, sentence);
	}

	/** The sentences of 'x def' and 'x' from one phrase. */
	private static void both(String kind, String phrase) {
		say(kind + "-def", "Describes a kind of " + phrase + " that usages can share.");
		say(kind, (phrase.matches("[aeiou].*") ? "An " : "A ") + phrase + ".");
	}

	/** The label without the word 'Usage', which a reader of the model does not need. */
	static String title(String kind, String label) {
		return TITLES.getOrDefault(kind, label.replaceFirst(" (As )?Usage$", ""));
	}

	static String description(String kind, String keyword) {
		return SENTENCES.getOrDefault(kind, kind.startsWith("kerml-")
				? "A '" + keyword + "' of the kernel modeling language." : "");
	}
}
