package com.adia.sysmlv2.form;

import java.util.List;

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
