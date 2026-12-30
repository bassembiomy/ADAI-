package com.adia.sysmlv2.form;

import java.util.List;
import java.util.Set;
import java.util.function.Predicate;

import com.adia.sysmlv2.model.Docs;
import com.adia.sysmlv2.model.Element;

/** Names, documentation and the text of the notes themselves. */
final class NameFields {
	private NameFields() {
	}

	static void general(Form form) {
		Element e = form.element;
		if (!e.isImport() && !Facts.isFilter(e) && !Facts.isInitial(e)) {
			Field name = form.add("general", "name", "text", text(e.declaredName))
					.text("Name", "The name other parts of the model use for it.");
			if (e.isDefinition() || Facts.isPackage(e) || Facts.isAlias(e)) name.required();
			Field shortName = form.add("general", "shortName", "text", text(e.declaredShortName))
					.text(Facts.isRequirement(e) ? "ID" : "Short name",
							"A second, short name such as a requirement or part number. It can be used like the name.");
			if (e.metaclass.startsWith("Requirement")) shortName.ask();
		}
		if (!e.isImport() && !Facts.isAlias(e) && !Facts.isFilter(e) && !Facts.isInitial(e) && !Facts.isNote(e)) {
			Field doc = form.add("general", "doc", "multiline", text(Docs.of(e)))
					.text("Documentation", "What it is and why, in your own words.");
			if (e.metaclass.startsWith("Requirement")) doc.ask();
		}
	}

	/** What the notation has no place for: an 'else if' declares nothing, a step with a block holds nothing else. */
	static void unwritable(Form form) {
		Element e = form.element;
		if (e.metaclass.equals("IfActionUsage") && e.owner.metaclass.equals("IfActionUsage") && e.mark("keyword") == null) {
			form.disable(f -> !f.name.equals("condition") && !f.name.equals("else"),
					"An 'else if' has no declaration of its own; only its condition and branches are written.");
		} else if (!form.draft && e.bodyStart < 0 && !Facts.blocks(e).isEmpty()) {
			form.disable(f -> f.name.equals("doc"), "A step with a block keeps its documentation in the block.");
		}
		if (!form.draft) unplaced(form);
	}

	private static final Set<String> NAMES = Set.of("name", "shortName");
	/** The clauses of a declaration behind its keyword. */
	private static final Set<String> DECLARATION = Set.of("name", "shortName", "typedBy", "specializes", "redefines",
			"references", "crosses", "multiplicity", "ordered", "nonunique", "value");
	/** The characteristics written before a keyword. */
	private static final Set<String> PREFIX = Set.of("direction", "abstract", "derived", "constant", "variation", "end",
			"individual", "portion", "visibility", "keywords");

	/** The fields of an element written so briefly that the notation has no place for them. */
	private static void unplaced(Form form) {
		Element e = form.element;
		boolean bare = e.mark("keyword") == null;
		if (bare && e.metaclass.equals("ActionUsage") && Facts.blocks(e.owner).contains(e)) {
			off(form, f -> !f.equals("doc"), "A branch written as a block has no declaration of its own.");
		}
		if (bare && e.metaclass.equals("ActionUsage") && Set.of("entry", "do", "exit").contains(text(e.role))
				&& e.declaredName == null) {
			off(form, f -> !NAMES.contains(f), "It declares nothing yet; give it a name first to say more about it.");
		}
		if ("effect".equals(e.role)) {
			off(form, f -> PREFIX.contains(f) || f.equals("value"),
					"The action a transition performs takes no characteristics of its own.");
			if (bare && !e.metaclass.equals("PerformActionUsage")) {
				off(form, DECLARATION::contains,
						"Written without a declaration; write 'do action name ...' in the text to say more about it.");
			}
		}
		if ("payload".equals(e.role) || e.owner.metaclass.equals("ForLoopActionUsage")
				&& e.metaclass.equals("ReferenceUsage")) {
			off(form, f -> PREFIX.contains(f) || f.equals("value"),
					"Written inside the clause of its step, it takes no characteristics or value of its own.");
			if ("payload".equals(e.role)) {
				off(form, f -> f.equals("shortName") && e.owner.metaclass.endsWith("FlowUsage")
						|| e.declaredName == null && DECLARATION.contains(f) && !f.equals("typedBy"),
						"What is carried is written by its definition alone; give it a name in the text to say more.");
			}
		}
		if (Facts.isKeyword(e)) {
			off(form, f -> NAMES.contains(f) || f.equals("about"),
					"Written as a keyword before a declaration, it says no more than which definition it is.");
		}
		if (e.metaclass.equals("ReferenceUsage") && e.owner.metaclass.equals("MetadataUsage") && e.declaredName == null) {
			off(form, NAMES::contains, "It is named by the feature it states the value of.");
		}
		if ("crossing".equals(e.role)) {
			off(form, f -> f.equals("end") || f.equals("value") || f.equals("keywords"),
					"What an end crosses is written inside the declaration of that end.");
		}
		if (bare && e.metaclass.equals("Comment")) {
			off(form, f -> f.equals("visibility"), "A note written as a bare comment has no visibility.");
		}
		if (bare && (e.metaclass.equals("SuccessionAsUsage") || e.metaclass.equals("TransitionUsage"))
				&& e.mark("first") == null && !canBeWrittenLong(e)) {
			off(form, DECLARATION::contains, "The short form it is written in has no place for this; "
					+ "write it as 'first a then b' in the text to say more about it.");
		}
	}

	/** A short succession is written long by naming the step before it, which needs a name. */
	private static boolean canBeWrittenLong(Element e) {
		if (e.mark("else") != null) return false;
		boolean source = false;
		for (Element.End end : e.ends) {
			if (end.role.equals("source")) source = end.element != null ? end.element.name != null : end.ref != null;
			// 'then decide d;': the target is declared behind the word 'then'.
			else if (end.role.equals("target") && end.element != null && end.ref == null) return false;
		}
		return source;
	}

	private static void off(Form form, Predicate<String> which, String reason) {
		form.disable(f -> which.test(f.name), reason);
	}

	static void note(Form form) {
		Element e = form.element;
		if (!Facts.isNote(e)) return;
		boolean rep = e.metaclass.equals("TextualRepresentation");
		if (rep) {
			form.add("general", "language", "text", text(e.language))
					.text("Language", "The language the text below is written in, such as ocl.").required();
		}
		form.add("general", "body", "multiline", text(Docs.clean(e.body)))
				.text("Text", "What the note says.").ask();
		if (e.metaclass.equals("Comment")) {
			form.add("general", "about", "references", Form.refs(e.about))
					.text("About", "The elements this note is about. Empty means the element that owns it.")
					.refers(List.of("Element")).count(0, null).ask();
		}
		if (!rep) {
			form.add("general", "locale", "text", text(e.language))
					.text("Locale", "The natural language of the text, such as en_US.");
		}
	}

	static String text(String value) {
		return value == null ? "" : value;
	}
}
